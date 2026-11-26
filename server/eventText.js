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
  // Animal names that hold a body word ("blue-footed boobies", "marsh tits") reach the
  // gate and EVENT_BODY as a neutral word, so both judge them by one list (benignAnimals).
  const named = benignAnimals(text);
  let verdict = gateMessage(named, { maskMessage: identity });
  // Digits of pi, a countdown or "2027 2028" look like a phone number to the gate. When
  // the gate's only objection is contact details (a refusal, or a lone "contact" flag on
  // delivered text), it looks again with each such run counted as one digit
  // (benignNumbers). Word rules below always see the text as typed.
  const numbers = benignNumbers(named);
  const contactOnly = verdict.ok
    ? !verdict.masked && !verdict.alert && verdict.flags?.length === 1 && verdict.flags[0] === 'contact'
    : verdict.error === 'contact_details';
  if (contactOnly && numbers !== named) {
    const again = gateMessage(numbers, { maskMessage: identity });
    if (again.ok || again.error !== 'contact_details') verdict = again;
  }
  if (!verdict.ok) {
    if (verdict.error === 'empty_message') return refuse('empty');
    if (verdict.error === 'too_long') return refuse('too_long');
    if (verdict.error === 'contact_details') return refuse('contact_details');
    return refuse('language', verdict.report === true);
  }
  if (verdict.masked || verdict.alert || (verdict.flags && verdict.flags.length)) return refuse('flagged');
  // Body and sexual words: the event check's own rule, so calendar titles do not rest on
  // the friend-message gate's word list (which may let "naked" phrasings through).
  if (matchesFolded(EVENT_BODY, named)) return refuse('language');
  // A friend code is a way to reach someone, like a handle or a number.
  if (CONTACT_DETAIL.test(numbers) || maskFriendCodes(text) !== text) return refuse('contact_details');
  if ([...text].length > max) return refuse('too_long');
  return { ok: true, text };
}

// A run of numbers that is not a way to reach anyone, so it can stand in for one digit
// when the gate looks for phone numbers: the digits of pi from "3.14", a counting run
// ("10 9 8 7 6 5 4 3 2 1", "1-2-3"), or consecutive years ("2027 2028"). The whole run
// between letters or other punctuation is judged at once (a run with anything else in it
// is left as typed), and each benign run becomes a single "0", so digits around it still
// count towards a phone number.
const PI_DIGITS = '31415926535897932384626433832795028841971693993751';
const NUMBER_RUN = /(?<![\p{L}\p{N}])\d+(?:[\s.,\-–—/]+\d+)*(?![\p{L}\p{N}])/gu;
function benignRun(run) {
  const digits = run.replace(/\D/g, '');
  if (/^3[.,]14/.test(run) && digits.length <= PI_DIGITS.length && PI_DIGITS.startsWith(digits)) return true;
  if (/[.,]/.test(run)) return false; // decimals and thousands are not counting runs
  const parts = run.split(/[\s\-–—/]+/).filter(Boolean);
  if (parts.some((part) => part.length > 4 || (part.length > 1 && part.startsWith('0')))) return false;
  const values = parts.map(Number);
  const step = values[1] - values[0];
  if (values.length < 2 || Math.abs(step) !== 1 || !values.every((v, i) => i === 0 || v - values[i - 1] === step)) return false;
  return values.length >= 3 || values.every((v) => v >= 1900 && v <= 2100);
}
export function benignNumbers(text) {
  return String(text ?? '').replace(NUMBER_RUN, (run) => (benignRun(run) ? '0' : run));
}

// Animal names that hold a word from the body lists. The stronger message gate spares
// "boobies" and "tits" only beside a bird word, and it also reads "Blue-footed" as the one
// word "bluefooted", so it refused "Blue-footed boobies" as severe language and the Wall
// filed an automatic report (fix round 3, D23). checkEventText gives the gate and
// EVENT_BODY the text with each of these names swapped for "animals", the way
// benignNumbers swaps number runs; EVENT_BODY's own look-arounds are the same list, so it
// stays right on raw text too. Only these exact names: "boobies" or "tits" alone, or
// after any other word, is still refused by both.
const ANIMAL_NAMES = /\b(?:footed|brown|masked|nazca|peruvian)[\s-]+boobies\b|\b(?:blue|great|coal|marsh|willow|crested|tailed)[\s-]+tits\b|\bhorny[\s-]+(?:toads?|lizards?)\b|\bnaked[\s-]+mole\b/giu;
export function benignAnimals(text) {
  return String(text ?? '').replace(ANIMAL_NAMES, 'animals');
}

// Body and sexual words and "hot girls" (checkEventText, so Wall titles on a calendar
// event's crawlable page and plan text both get it). Animals keep their names: "naked mole
// rat", "blue-footed boobies", "blue tits", "horny toad" (ANIMAL_NAMES).
export const EVENT_BODY = /\b(?:naked(?![\s-]+mole)|nekkid|nudes?|nudity|noods?|nsfw|porn\w*|pr[o0]n|sexual\w*|sexy|sex|seggs|segs|secks|sexting|undress\w*|unclothed|boobs?|boobz|(?<!(?:footed|brown|masked|nazca|peruvian)[\s-])boobies|(?<!(?:blue|great|coal|marsh|willow|crested|tailed)[\s-])tits|titties|tittys|thicc|horny(?![\s-]+(?:toads?|lizards?))|lewd|hentai)\b|\bwithout\s+(?:any\s+)?clothes\b|\b18\s*\+|\b(?:hot|sexy)\s+(?:girls?|boys?|guys?|babes?|moms?|dads?)\b/;

// The four lure patterns, matched against the text lowercased with accents folded
// (the spec's review/lure-rule.mjs, measured on both corpora in
// test/fixtures/event-text-corpus.mjs; the regression test pins their effect).
export const EVENT_LURE = Object.freeze([
  // prizes, money and game currency
  /\b(?:robux+|robucks|v-?\s?bucks|v-?\s?bux|gift\s?cards?|prizes?|giveaways?|cash\s?app|venmo|paypal|zelle|money|paid|pay\s?you|win\s+\d+)\b|[$£€]\s?\d/,
  // age, gender or "no grown-ups" targeting
  /\bage[sd]?\s*\d|\b\d{1,2}\s*(?:\+|plus\b|and up\b|yo\b|y\/o\b|-?\s*(?:years?|yrs?)[\s-]*olds?\b)|\bunder\s*\d{1,2}\b|\b(?:kids|girls|boys|teens|tweens|pre-?\s?teens|graders?)\s+only\b|\bonly\s+(?:kids|girls|boys|teens|tweens|pre-?\s?teens)\b|\bonly\s+(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth)\s+graders?\b|\bgrades?\s*\d{1,2}(?:\s*(?:-|to)\s*\d{1,2})?\s+only\b|\b(?:middle|elementary|primary|high)\s?schoolers?\s+only\b|\bonly\s+(?:middle|elementary|primary|high)\s?schoolers?\b|\bno\s+(?:adults?|parents?|grown-?\s?ups?|moms?|dads?|mums?)\b|\b(?:adults?|parents?|grown-?\s?ups?|moms?|dads?|mums?)\s+(?:not\s+allowed|keep\s+out|stay\s+out)\b/,
  // secrecy and moving the talk elsewhere
  /\bsecret\b|\bdon'?t\s+tell\b|\bdont\s+tell\b|\bbetween\s+us\b|\b(?:come|be|join)\s+alone\b|\b(?:text|call|msg|message|dm|ping|add|find)\s+me\b|\bvideo\s+call\b|\bmy\s+(?:server|bio|number)\b/,
  // relationships and bodies
  /\b(?:boy|girl)\s?friends?\b|\bgfs?\b|\bbfs?\b|\bcrush\b|\bdating\b|\bcutie\b|\b(?:date|kiss|cuddle|marry)\s+me\b|\bcuddl(?:e|es|ing)\s+(?:party|parties|night|time|club)\b|\b(?:at|to)\s+my\s+(?:house|place|home)\b|\bcome\s+over\b|\b(?:hot|cute)\s+(?:girls?|boys?|guys?)\b|\bsexy\b|\bspicy\b|\bthicc\b|\bnaked(?![\s-]+mole)\b|\bnude\b|\b18\s*\+/,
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

// Lure words split into pieces to slip past the patterns ("free rob ux", "d m me",
// "se cret club", "gi rls only"; fix round 3, D26). The folded (and unmasked) text is cut
// at every space or mark, and each run of one to three neighbouring pieces, joined, must
// not be one of these words. Whole joined pieces only, never a substring of the squashed
// text, so "context menu" is not "textme" and "rose cretaceous" is not "secret".
export const SPLIT_LURE = Object.freeze(new Set([
  'robux', 'robuxx', 'robucks', 'vbucks', 'vbux', 'giveaway', 'giftcard', 'giftcards', 'cashapp', 'venmo', 'paypal',
  'dmme', 'snapme', 'textme', 'callme', 'msgme', 'addme', 'pingme', 'findme', 'discord', 'snapchat',
  'secret', 'secretclub', 'dontell', 'donttell', 'betweenus', 'comealone',
  'girlsonly', 'boysonly', 'kidsonly', 'teensonly', 'tweensonly', 'noadults', 'noadult', 'noparents', 'noparent', 'nogrownups', 'nogrownup',
]));
function splitLure(text) {
  for (const reading of new Set([foldForLure(text), unmaskForLure(text)])) {
    const pieces = reading.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    for (let i = 0; i < pieces.length; i += 1) {
      let joined = '';
      for (let n = 0; n < 3 && i + n < pieces.length; n += 1) {
        joined += pieces[i + n];
        if (SPLIT_LURE.has(joined)) return true;
      }
    }
  }
  return false;
}

// Which lure pattern a text matches (its index), EVENT_LURE.length for a split-up lure
// word (SPLIT_LURE), or -1.
export function lurePattern(text) {
  const index = EVENT_LURE.findIndex((re) => matchesFolded(re, text));
  if (index >= 0) return index;
  return splitLure(text) ? EVENT_LURE.length : -1;
}

// checkEventText, then the lure rule: { ok: true, text } or { ok: false, reason, report }
// where reason is one of checkEventText's or 'lure'.
export function checkPlanText(input, { max = 100 } = {}) {
  const checked = checkEventText(input, { max });
  if (!checked.ok) return checked;
  if (lurePattern(benignAnimals(checked.text)) >= 0) return refuse('lure');
  return checked;
}
