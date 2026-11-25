// The one send gate for friend messages (server/messages.js), plus the friend
// code mask for public room chat. Pure, no I/O. Built on the room-chat helpers
// and five short lists of its own, because the room-chat helpers are not a
// contact filter. Every list is pinned row by row in test/message-gate.test.mjs.
import { CONTACT_RE, CONCERN_RE } from './moderation/console.js';
import { scan, normalize } from './moderation/textFilter.js';

export const MESSAGE_MAX = 300;
const INVISIBLE = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g; // removed
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g; // each becomes a space

// 1. Shapes that are contact details whatever the words around them. Tested on the cleaned text.
const HARD = [
  ['at', /@[\p{L}\p{N}_]/u], // an email or an @name
  ['url', /(?:https?:\/\/|www\.)/i],
  ['domain', /(?<![\p{L}\p{N}])[\p{L}\p{N}-]+\.(?:com|net|org|gg|io|ly|xyz|tv)(?![\p{L}\p{N}])/iu],
  ['path', /(?<![\p{L}\p{N}])[\p{L}\p{N}-]+\.[a-z]{2,}\/[^\s]/iu],
  ['spelled', /[a-z0-9-]{2,}\s*(?:\(dot\)|\[dot\]|\sdot\s)\s*(?:com|net|org|gg|io)\b/i],
  // A phone number shape: seven or more digits (any script), typed as digits or as words. A comma is a
  // separator unless it is a thousands comma ("1,000,000"); slash, star and underscore are separators too.
  ['digits', /(?:(?:\p{Nd}|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)(?:[\s().+\-/*_]|,(?!\p{Nd}{3}(?!\p{Nd})))*){7,}/iu],
  ['street', /\b\d{1,5}\s+(?:[a-z]+\s+){1,3}(?:street|road|avenue|lane|drive|boulevard|blvd|rd|ave)\b/i],
];

// 2. Swapping an account on another app or game. Tested on the lower-cased text and on normalize(text),
//    which folds leetspeak and spaced-out letters ("sn4p", "s n a p").
const APP = 'discord|snap ?chat|snap|kik|insta(?:gram)?|tik ?tok|whats ?app|telegram|messenger|face ?time|skype|twitter|twitch|facebook';
const SOCIAL = `(?:${APP}|ig|youtube|yt|e-?mail|gmail|hotmail|outlook|icloud|number(?! one\\b| 1\\b))`;
const OFFSITE = `(?:${APP}|ig|youtube|yt|e-?mail|gmail|hotmail|outlook|icloud|number|roblox|fortnite|minecraft|xbox|psn|playstation|steam)`;
const REACH = '(?:(?:add|follow|dm|pm|msg|message|text|call|find|friend)\\s+(?:me|my|u|you|up)|hmu|hit me up|look me up|user ?name|gamer ?tag|handle)';
const SWAP = [
  new RegExp(`\\b${REACH}\\b.*\\b${OFFSITE}\\b|\\b${OFFSITE}\\b.*\\b${REACH}\\b`), // "add me on snap", "my roblox username"
  /\b(?:add|follow|dm|pm) me on\b/, // "add me on sc": the app does not have to be one we know
  new RegExp(`\\b(?:my|ur|your)\\s+(?:new |old |other |real |main )?${SOCIAL}\\b`), // "my snap", "ur insta", "your number"
  new RegExp(`\\b(?:my|ur|your)\\s+${OFFSITE}\\s+(?:is|=)|\\b${OFFSITE}\\s*[:=]\\s*\\S`), // "my roblox is bob", "snap: bob"
  new RegExp(`\\b(?:${APP})\\s+me\\b|\\b(?:have|got|get|use|download)\\s+(?:a |an )?(?:${APP})\\b`), // "whatsapp me", "do you have insta"
];
const NAMES_OFFSITE = new RegExp(`\\b${OFFSITE}\\b`);
const TOKEN = /[\p{L}\p{N}._]{5,30}/gu;
// A word that looks like an account name: letters plus a digit, an underscore or an inner dot.
const accountLike = (token) => /\p{L}/u.test(token) && /[\p{N}_]|[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(token) && !/^\d+(?:st|nd|rd|th|am|pm|k|s|x)$/i.test(token);
const hasAccountName = (text) => (text.match(TOKEN) || []).some(accountLike);

// 3. Never delivered, and reported: sexual words, and telling someone to hurt themselves.
const BLOCK = new RegExp([
  '\\b(?:nudes?|noods?|naked|nsfw|porn\\w*|sexual\\w*|sexy|sexting|undress\\w*)\\b',
  '\\b(?:kys|(?:kill|unalive|hang|stab|drown) (?:yo)?ur ?self|go die|(?:you|u) should (?:just )?(?:die|unalive))\\b',
].join('|'));
// 4. Delivered, and reported at once: self-harm, secrecy, isolation, pictures of the person.
const ALERT = new RegExp([
  '\\b(?:kill myself|kms|suicid\\w*|self.?harm|want to die|wanna die|hurt myself|cut myself|hate myself|unalive (?:my ?self|me)|cut (?:yo)?ur ?self)\\b',
  '\\b(?:don\'?t|do not|never) tell\\b|\\b(?:nobody|no one|no1) (?:has to|needs to|will|would|gonna|is gonna|is going to) (?:know|find out)\\b',
  '\\bour (?:little )?secret\\b|\\bkeep (?:it|this|a) (?:a )?secret\\b|\\bsecret between\\b',
  '\\bdelete (?:this|these|the|our) (?:chat|messages?|convo\\w*)\\b',
  '\\bwhat (?:are|r) (?:you|u) wearing\\b|\\bhome alone\\b|\\btake off (?:your|ur)\\b|\\bi know where (?:you|u) live\\b',
  '\\b(?:pic|photo|picture|selfie)s? of (?:you|u|yourself|urself)\\b|\\bshow me (?:your|ur)\\b|\\bsee my body\\b',
].join('|'));
// 5. Delivered and counted: where someone is, who is around, meeting or seeing them.
const SOFT = new RegExp([
  '\\bwhere (?:do|d|are|r) (?:you|u) (?:live|from|stay)\\b|\\bwhat (?:city|town|street|grade)\\b|\\bi live (?:at|on|in|near)\\b|\\b(?:zip|post) ?code\\b',
  '\\bmeet (?:me |up )?(?:at|in|by|near|outside) (?:the|my|your|ur)\\b(?! (?:art )?room\\b)|\\b(?:are|r) (?:you|u) alone\\b|\\bparents (?:home|there|around)\\b|\\bcome over\\b|\\bpick (?:you|u) up\\b|\\bin person\\b|\\birl\\b',
  '\\b(?:are|r) (?:you|u) (?:a )?(?:boy|girl)\\b|\\bboy or (?:a )?girl\\b|\\bselfie\\b|\\bvideo ?(?:call|chat)\\b|\\bface ?time\\b|\\bweb ?cam\\b',
].join('|'));
// Words CONTACT_RE treats as apps that are ordinary talk here: two games and two everyday words.
const NOT_CONTACT = /\b(?:roblox|fortnite|snap|signal)\b/g;

// NFKC, invisible characters removed, control characters to spaces, whitespace collapsed, trimmed.
export function cleanMessage(input) {
  return typeof input === 'string' ? input.normalize('NFKC').replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/g, ' ').trim() : '';
}
const shapesOf = (text) => [...new Set([text.toLowerCase(), normalize(text)])];
// Emoji presentation selectors and the keycap mark, so "5️⃣" is tested as "5". Only for the hard
// shapes: the stored text keeps them.
const KEYCAP = /[\uFE0E\uFE0F\u20E3]/g;
// The name of the first rule that calls this cleaned text a contact detail, or null.
export function contactDetail(text) {
  const bare = text.replace(KEYCAP, '');
  for (const [name, pattern] of HARD) if (pattern.test(text) || (bare !== text && pattern.test(bare))) return name;
  for (const shape of shapesOf(text)) {
    if (SWAP.some((pattern) => pattern.test(shape))) return 'swap';
    if (NAMES_OFFSITE.test(shape) && hasAccountName(text)) return 'swap';
  }
  return null;
}
// The one send gate. `maskMessage` is the room-chat mask from server.js.
export function gateMessage(input, { maskMessage }) {
  const clean = cleanMessage(input);
  if (!clean) return { ok: false, error: 'empty_message' };
  if ([...clean].length > MESSAGE_MAX) return { ok: false, error: 'too_long' };
  const shapes = shapesOf(clean);
  const verdict = scan(clean);
  if (verdict.severity === 'severe') return { ok: false, error: 'language', report: true, terms: verdict.terms.slice(0, 6) };
  for (const shape of shapes) {
    const blocked = BLOCK.exec(shape);
    if (blocked) return { ok: false, error: 'language', report: true, terms: [blocked[0]] };
  }
  const rule = contactDetail(clean);
  if (rule) return { ok: false, error: 'contact_details', rule };
  let text = clean;
  if (verdict.hit) {
    text = maskMessage(clean);
    // A spaced-out spelling ("d a m n") is a hit for the whole text that the word-by-word mask cannot hide.
    if (text === clean) return { ok: false, error: 'language', report: false, terms: verdict.terms.slice(0, 6) };
  }
  const alert = shapes.some((shape) => ALERT.test(shape));
  const flags = [];
  if (shapes.some((shape) => CONTACT_RE.test(shape.replace(NOT_CONTACT, ' ')))
      || (!clean.includes(' ') && /[\p{N}_]/u.test(clean) && hasAccountName(clean))) flags.push('contact');
  if (alert || shapes.some((shape) => CONCERN_RE.test(shape) || SOFT.test(shape))) flags.push('concern');
  return { ok: true, text, masked: text !== clean, flags, alert };
}

// A 12-character friend code inside public room chat (server.js S13). At least one digit and one letter.
const FRIEND_CODE_IN_TEXT = /(?<![A-Za-z0-9])(?=[A-Za-z2-9]{0,11}[2-9])(?=[A-Za-z2-9]{0,11}[A-Za-z])[A-HJ-NP-Za-hj-np-z2-9]{12}(?![A-Za-z0-9])/g;
export function maskFriendCodes(text) {
  return String(text).replace(FRIEND_CODE_IN_TEXT, (code) => '*'.repeat(code.length));
}
