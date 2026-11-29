// Look-alike characters, folded into the reading the contact rules judge (chat focus round 5, FV4-1). Pure, no I/O.
// Shared by the friend-message gate and room chat (server/messageGate.js, server/chatPipeline.js), so a word that prints
// like "gmail" or "lily.art" is read as that word whatever script its letters come from, and a mark that prints like a
// full stop is read as one. Nothing here bans a script: names and messages keep their letters; only the gate's reading
// of them is folded.
//
// foldedOf(text) is that reading. It keeps "@" and turns every full-stop look-alike into ".", then drops accents and
// other marks, folds letter symbols NFKC leaves alone (regional-indicator, negative-squared and negative-circled letters,
// and a run of bracketed letters such as "(g)(m)(a)(i)(l)", what NFKC makes of the parenthesized letters), lower-cases,
// and maps look-alike letters to Latin: a hand-made map (Cyrillic, Greek, Armenian, Cherokee, Lisu, Coptic, Latin small
// capitals, Latin letters with a hook or a stroke, and the fancy-text letters Unicode's confusables lack), then every
// other letter Unicode's confusables data reads as one Latin letter (server/confusables.js: Canadian syllabics, Runic,
// Tifinagh, Hebrew, Arabic, NKo, Georgian, Ethiopic, Malayalam and more; chat focus round 6, FV5-2). A spelled-out
// "d o t", "d-o-t", "d_o_t", "period" or "[d]" reads as " dot ", "[.]" and "(.)" as ".", and a TLD spelled out letter by
// letter after " dot " as one word ("dot c o m"). Digits inside an email provider's name ("gma1l", "h0tmail") are read by
// the provider rule itself (server/messageGate.js).
//
// mixesScripts(name) is the mention reading's backstop (server/chatPipeline.js): a word of a display name that mixes
// letters of two scripts and still does after the fold (a look-alike letter the fold does not know, mixed into a Latin
// word: "Gmai" with a letter from a script no table covers) is never read as a mention, so such a name cannot excuse an
// address. A name the fold reads whole ("\u0410nna" is anna) and a name in one script ("\u041C\u0430\u0440\u0438\u044F") stay mentions; Latin
// with Chinese, Japanese or Korean is ordinary ("Miku\u3061\u3083\u3093").
import { CONFUSABLE_LETTERS } from './confusables.js';

// Upper-case letters whose lower-case form looks like another letter: folded before lower-casing ("Η" prints as H,
// "η" as n).
const UPPER = {
  Η: 'h', Ν: 'n', Υ: 'y', Μ: 'm', Ϲ: 'c', Ϳ: 'j', Ϝ: 'f', // Greek
  Տ: 's', // Armenian
};
// Cherokee capitals (and their small letters, which print as small capitals) that look like a Latin letter.
const CHEROKEE = {
  0x13A0: 'd', 0x13A1: 'r', 0x13A2: 't', 0x13A5: 'i', 0x13A9: 'y', 0x13AA: 'a', 0x13AB: 'j', 0x13AC: 'e', 0x13B3: 'w',
  0x13B7: 'm', 0x13BB: 'h', 0x13C0: 'g', 0x13C2: 'h', 0x13C3: 'z', 0x13CF: 'b', 0x13D2: 'r', 0x13D4: 'w', 0x13D5: 's',
  0x13D9: 'v', 0x13DA: 's', 0x13DE: 'l', 0x13DF: 'c', 0x13E2: 'p', 0x13E6: 'k', 0x13E7: 'd', 0x13EB: 'o', 0x13F3: 'g',
  0x13F4: 'b',
};
for (const [code, latin] of Object.entries(CHEROKEE)) {
  const upper = Number(code);
  UPPER[String.fromCodePoint(upper)] = latin;
}
// Lower-case (or caseless) letters that look like a Latin letter.
const LOWER = {
  // Cyrillic
  а: 'a', в: 'b', г: 'r', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', п: 'n', р: 'p', с: 'c', т: 't', у: 'y', х: 'x',
  ш: 'w', ъ: 'b', ь: 'b', ѕ: 's', і: 'i', ї: 'i', ј: 'j', һ: 'h', ԁ: 'd', ԛ: 'q', ԝ: 'w', ӏ: 'l', ү: 'y', ұ: 'y', ҳ: 'x',
  қ: 'k', ӄ: 'k', ѵ: 'v', ѡ: 'w', ԑ: 'e', ө: 'o', ҫ: 'c', ӽ: 'x', ӿ: 'x', ҽ: 'e', ҿ: 'e', ԧ: 'h', ꙇ: 'i',
  // Greek
  α: 'a', β: 'b', γ: 'y', ε: 'e', ζ: 'z', η: 'n', ι: 'i', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', σ: 'o', ς: 'c', τ: 't',
  υ: 'u', χ: 'x', ω: 'w', ϲ: 'c', ϳ: 'j', ϵ: 'e', ϱ: 'p',
  // Armenian
  ա: 'w', գ: 'q', զ: 'q', հ: 'h', ո: 'n', ս: 'u', ց: 'g', օ: 'o', լ: 'l', ռ: 'n', ր: 'n', ք: 'p', յ: 'j',
  // Coptic
  ⲁ: 'a', ⲉ: 'e', ⲓ: 'i', ⲕ: 'k', ⲛ: 'n', ⲟ: 'o', ⲣ: 'p', ⲥ: 'c', ⲧ: 't', ⲩ: 'y', ⲭ: 'x', ⲱ: 'w',
  // Lisu (caseless; they print as Latin capitals)
  ꓐ: 'b', ꓑ: 'p', ꓓ: 'd', ꓔ: 't', ꓖ: 'g', ꓗ: 'k', ꓙ: 'j', ꓚ: 'c', ꓜ: 'z', ꓝ: 'f', ꓟ: 'm', ꓠ: 'n', ꓡ: 'l', ꓢ: 's',
  ꓣ: 'r', ꓦ: 'v', ꓧ: 'h', ꓪ: 'w', ꓫ: 'x', ꓬ: 'y', ꓮ: 'a', ꓰ: 'e', ꓲ: 'i', ꓳ: 'o', ꓴ: 'u',
  // Latin small capitals, which NFKC leaves alone ("sᴇɴᴅ ɴᴜᴅᴇs")
  ᴀ: 'a', ʙ: 'b', ᴄ: 'c', ᴅ: 'd', ᴇ: 'e', ꜰ: 'f', ɢ: 'g', ʜ: 'h', ɪ: 'i', ᴊ: 'j', ᴋ: 'k', ʟ: 'l', ᴍ: 'm', ɴ: 'n', ᴏ: 'o',
  ᴘ: 'p', ǫ: 'q', ꞯ: 'q', ʀ: 'r', ꜱ: 's', ᴛ: 't', ᴜ: 'u', ᴠ: 'v', ᴡ: 'w', ʏ: 'y', ᴢ: 'z', ᴩ: 'p',
  // Latin letters NFKC leaves alone: a hook, a stroke, a dotless or a script form
  ɑ: 'a', ɓ: 'b', ƀ: 'b', ƈ: 'c', ɕ: 'c', ɗ: 'd', ɖ: 'd', đ: 'd', ȡ: 'd', ɛ: 'e', ƒ: 'f', ɠ: 'g', ǥ: 'g', ɡ: 'g', ɦ: 'h',
  ħ: 'h', ɨ: 'i', ı: 'i', ɩ: 'i', ȷ: 'j', ʝ: 'j', ɟ: 'j', ƙ: 'k', ł: 'l', ɫ: 'l', ɭ: 'l', ɬ: 'l', ƚ: 'l', ȴ: 'l', ɱ: 'm',
  ɲ: 'n', ɳ: 'n', ȵ: 'n', ø: 'o', ɵ: 'o', ƥ: 'p', ʠ: 'q', ɋ: 'q', ɽ: 'r', ɍ: 'r', ɾ: 'r', ʂ: 's', ȿ: 's', ƭ: 't', ʈ: 't',
  ŧ: 't', ȶ: 't', ʉ: 'u', ʋ: 'v', ⱱ: 'v', ⱳ: 'w', ƴ: 'y', ɏ: 'y', ȥ: 'z', ʐ: 'z', ʑ: 'z', ƶ: 'z', ɀ: 'z',
};
for (const [code, latin] of Object.entries(CHEROKEE)) {
  const upper = Number(code);
  const lower = upper >= 0x13F0 ? upper + 8 : upper - 0x13A0 + 0xAB70;
  LOWER[String.fromCodePoint(lower)] = latin;
}
// Fancy-text letters that print as a Latin letter and that Unicode's confusables data lacks (chat focus round 6, FV5-2):
// the Canadian syllabics and the Yi alphabet of "fancy text" generators ("\u161C\u15F0\u15E9I\u14AA" and
// "\uA045\uA0B5\uA34F\uA024\uA492" for GMAIL), Ukrainian ie, kra and the Greek small san.
// The currency signs of the "currency" fancy-text alphabet whose shape no Unicode data reads as a letter (focus round 7,
// FV6-3: "\u20B2\u20A5\u20B3\u0142\u2C60" for GMAIL): austral A, baht B, cedi C, French franc F, guarani G, naira N, peso P and hryvnia S. The
// alphabet's other signs (mill, kip, tugrik, won, dong, cent, yen) are read through server/confusables.js.
const FANCY = {
  '\u15E9': 'a', '\u1455': 'c', '\u156E': 'e', '\u161C': 'g', '\u144E': 'n', '\u146B': 'q', '\u1515': 's', '\u15EF': 'w', '\u1614': 'z',
  '\u0454': 'e', '\u0404': 'e', '\u0138': 'k', '\u03FB': 'm',
  '\u20B3': 'a', '\u0E3F': 'b', '\u20B5': 'c', '\u20A3': 'f', '\u20B2': 'g', '\u20A6': 'n', '\u20B1': 'p', '\u20B4': 's',
};
[...'\uA34F\uA303\uA253\uA038\uA35F\uA387\uA045\uA0C5\uA024\uA02D\uA018\uA492\uA0B5\uA224\uA0A6\uA263\uA1B0\uA2EA\uA317\uA4C4\uA00E\uA0F4\uA14F\uA2BC\uA329\uA074']
  .forEach((ch, i) => { FANCY[ch] = String.fromCharCode(0x61 + i); });
for (const [ch, latin] of Object.entries(FANCY)) {
  if (ch.toLowerCase() !== ch) UPPER[ch] = latin;
  else LOWER[ch] = latin;
}
// Every other letter Unicode's confusables read as one Latin letter (server/confusables.js). The hand-made map wins: a
// capital whose small letter it maps is left to the small letter ("\u0406" is "\u0456", i), and a capital's small letter
// that is not mapped yet reads as the capital does ("\u03FA" and "\u03FB" are both m).
const mapped = (ch) => ch in UPPER || ch in LOWER || ch.toLowerCase() in LOWER;
for (const [latin, chars] of Object.entries(CONFUSABLE_LETTERS)) {
  for (const ch of chars) {
    if (mapped(ch)) continue;
    const lower = ch.toLowerCase();
    if (lower === ch) { LOWER[ch] = latin; continue; }
    UPPER[ch] = latin;
    if ([...lower].length === 1 && lower.toUpperCase() === ch && !mapped(lower)) LOWER[lower] = latin;
  }
}
const charClass = (chars) => chars.map((ch) => (/[\\\]^-]/.test(ch) ? `\\${ch}` : ch)).join('');
// Lower-cased, with every look-alike letter read as its Latin letter. Marks are left as they are. Read character by
// character from the two maps: the same reading as replacing a character class of every key, without compiling classes of
// hundreds of characters on a fresh gate worker's first line (focus round 7). No key is ASCII, so ASCII text is only
// lower-cased.
const UPPER_MAP = new Map(Object.entries(UPPER));
const LOWER_MAP = new Map(Object.entries(LOWER));
const ASCII_ONLY = /^\p{ASCII}*$/u;
const mapEach = (text, map) => {
  let out = '';
  for (const ch of text) out += map.get(ch) ?? ch;
  return out;
};
export const foldLetters = (text) => {
  const s = String(text);
  if (ASCII_ONLY.test(s)) return s.toLowerCase();
  return mapEach(mapEach(s, UPPER_MAP).toLowerCase(), LOWER_MAP);
};
// The capitals that print as an l but fold to i ("\u0196", "\u0399", "\u0406": Unicode's confusables read them as l, their
// small letters print as i), and a capital I after a small letter ("aoI"). The provider rule also reads them as l
// (server/messageGate.js: "@ao\u0196" is aol), since its three-letter providers are read without look-alike digits.
const L_CAPITALS = [...CONFUSABLE_LETTERS.l].filter((ch) => foldLetters(ch) !== 'l');
export const L_LIKE = new RegExp(`[${charClass(L_CAPITALS)}]|(?<=\\p{Ll})I`, 'gu');

// Full-stop look-alikes. Built from the Unicode 15.0 character names: every character whose name has FULL STOP, DOT,
// POINT, PERIOD or MIDDLE as a word or names one single dot (the eight single-dot braille cells, "BRAILLE PATTERN DOTS-7":
// chat focus round 6, FV5-3), that is punctuation, a symbol or a spacing mark and that NFKC leaves alone; the
// letters that are only a dot (ARABIC BASELINE ROUND DOT, CANADIAN SYLLABICS FINAL MIDDLE DOT and RAISED DOT, LATIN
// LETTER SINOLOGICAL DOT, the Duployan dots, DEVANAGARI SIGN HIGH SPACING DOT, LISU LETTER TONE MYA TI); and round
// bullets and small circles whose names lack those words (BULLET, BLACK CIRCLE, WHITE BULLET, RING OPERATOR, Z NOTATION
// SPOT, RUNIC SINGLE PUNCTUATION, TIBETAN TSHEG, DEVANAGARI ABBREVIATION SIGN, RING POINT..., and since chat focus round 12,
// FV11V-2, the heavy circles: HEAVY LARGE CIRCLE, the red ring emoji, HEAVY CIRCLE WITH CIRCLE INSIDE, HEAVY CIRCLE). Left out: alphabets and
// syllables named DOT (HANGUL SYLLABLE DOT, YI SYLLABLE DOT), letters with a dot accent ("WITH DOT ABOVE": the accent is
// dropped with the other marks), accents named MIDDLE, format characters (cleanMessage removes them) and characters NFKC
// already turns into a full stop. Generator: scripts/lookalike-dots.py (Python 3.12's unicodedata, no network).
export const DOT_CLASS = (
  "\\u002E\\u00B7\\u0589\\u061E\\u06D4\\u0701-\\u0702\\u0887-\\u0888\\u0970-\\u0971\\u0F0B-\\u0F0C\\u1362\\u1427\\u166E\\u16EB"
  + "\\u1803\\u1809\\u18DF\\u2022\\u2027\\u2041\\u2056\\u2058-\\u205B\\u2214\\u2218-\\u2219\\u2238\\u2299\\u22A1\\u22C5"
  + "\\u22D6-\\u22D7\\u22F5\\u237F\\u23A8\\u23AC\\u25CB\\u25CF\\u25E6\\u25EC\\u2686\\u2688\\u26AA-\\u26AC\\u26FF\\u279B\\u27C7"
  + "\\u27D0-\\u27D1\\u27D3-\\u27D4\\u2801-\\u2802\\u2804\\u2808\\u2810\\u2820\\u2840\\u2880\\u2981\\u2991-\\u2992"
  + "\\u299D\\u29CA\\u2A00\\u2A03\\u2A15\\u2A25\\u2A2A\\u2A30\\u2A40"
  + "\\u2A51-\\u2A52\\u2A5A-\\u2A5B\\u2A66-\\u2A67\\u2A6A\\u2A6D\\u2A7F-\\u2A84\\u2A97-\\u2A98\\u2ABD-\\u2ABE\\u2AC3-\\u2AC4"
  + "\\u2B24\\u2B55\\u2B57-\\u2B58\\u2CF9\\u2CFE\\u2E1E-\\u2E1F\\u2E2A-\\u2E2D\\u2E30-\\u2E31\\u2E33\\u2E3C\\u2E48\\u2FF2-\\u2FF3\\u3002"
  + "\\u30FB\\uA4F8\\uA4FF\\uA60E\\uA6F3\\uA78F\\uFBB2-\\uFBB3\\uFE45-\\uFE46\\u{10101}\\u{10A50}\\u{10AF2}-\\u{10AF4}"
  + "\\u{10B3A}-\\u{10B3D}\\u{10B9C}\\u{10F57}\\u{10F59}\\u{11049}-\\u{1104A}\\u{115C4}\\u{11F49}-\\u{11F4B}\\u{16AF5}"
  + "\\u{16E98}\\u{1BC84}\\u{1BC94}\\u{1BC9F}\\u{1D80E}-\\u{1D843}\\u{1D884}\\u{1D886}-\\u{1D889}"
  + "\\u{1D88B}-\\u{1D88D}\\u{1D8A4}-\\u{1D8A6}\\u{1D8A8}-\\u{1D8AA}\\u{1D8AC}-\\u{1D8AD}\\u{1D8B4}-\\u{1D8B6}"
  + "\\u{1D8C4}-\\u{1D8DA}\\u{1D8FB}-\\u{1D8FC}\\u{1DA88}\\u{1F1A0}-\\u{1F1A2}\\u{1F4A0}\\u{1F52F}\\u{1F595}-\\u{1F596}"
  + "\\u{1F784}-\\u{1F788}\\u{1F906}\\u{1F90A}-\\u{1F90B}\\u{1F91E}\\u{1FB3C}-\\u{1FB3F}\\u{1FB41}-\\u{1FB44}"
  + "\\u{1FB46}-\\u{1FB4A}\\u{1FB4C}-\\u{1FB4F}\\u{1FB51}-\\u{1FB55}\\u{1FB57}-\\u{1FB5A}\\u{1FB5C}-\\u{1FB60}"
  + "\\u{1FB62}-\\u{1FB65}\\u{1FB67}\\u{1FBA0}-\\u{1FBAD}\\u{1FBBC}\\u{1FBBE}\\u{1FBC2}"
);
// The spacing marks among them (HANGUL SINGLE and DOUBLE DOT TONE MARK, MUSICAL SYMBOL COMBINING AUGMENTATION DOT) stand
// on their own: a mark in a character class would read as part of the character before it.
const DOT_LIKE = new RegExp(`[${DOT_CLASS}]|\\u302E|\\u302F|\\u{1D16D}`, 'gu');
// The Arabic-Indic zeros print as a dot; they are a dot only where no other Arabic-Indic digit stands next to them, so a
// number typed in those digits stays a number.
const ARABIC_ZERO = /(?<![\u0660-\u0669\u06F0-\u06F9])[\u0660\u06F0](?![\u0660-\u0669\u06F0-\u06F9])/gu;
// A combining dot that sits on a space prints as a dot of its own (NFKC turns DOT ABOVE, U+02D9, into a space and
// COMBINING DOT ABOVE). On a letter it is an accent, dropped with the other marks.
const SPACING_DOT_MARK = /(?:^|\s)(?:\u0307|\u0323|\u0358|\u1DF8)+/gu;
// Regional-indicator, negative-squared and negative-circled letters ("bubble" fancy text: chat focus round 6, FV5-1) print as
// letters, and NFKC leaves them alone.
// NEGATIVE SQUARED LATIN SMALL LETTER D (U+1F1A5) reads as d too (focus round 8, FV7V-1).
const LETTER_LIKE = /[\u{1F1E6}-\u{1F1FF}\u{1F170}-\u{1F189}\u{1F150}-\u{1F169}\u{1F1A5}]/gu;
const letterBase = (code) => (code >= 0x1F1E6 ? 0x1F1E6 : code >= 0x1F170 ? 0x1F170 : 0x1F150);
const letterOf = (ch) => (ch === '\u{1F1A5}' ? 'd' : String.fromCharCode(0x61 + ch.codePointAt(0) - letterBase(ch.codePointAt(0))));
// The parenthesized letters (U+249C.., U+1F110..), which NFKC turns into "(g)(m)(a)(i)(l)": a run of two or more bracketed
// letters reads as the word (FV5-1), and so does one bracketed letter glued to a letter ("g(m)ail"), except "(a)", which
// is the at sign spelled ("sam(a)gmail"), and "(d)", which is "dot" spelled.
const BRACKETED_RUN = /(?:\(\p{L}\)){2,}/gu;
const BRACKETED_GLUED = /(?<=\p{L})\(((?![aAdD])\p{L})\)|\(((?![aAdD])\p{L})\)(?=\p{L})/gu;
const unbracket = (text) => text.replace(BRACKETED_RUN, (run) => run.replace(/[()]/g, '')).replace(BRACKETED_GLUED, (_, a, b) => a || b);
// A full stop in brackets: "lilyart[.]com", "lilyart (.) com" (FV5-6).
const BRACKETED_DOT = / ?[([{<] ?\. ?[)\]}>] ?/gu;
// "d o t", "d.o.t", "d-o-t", "d_o_t", "d*o*t", "D O T", "period" and "[d]", "(d)" spelled for "dot" (FV5-6). Not "period"
// after an ordinal or a word that makes it a school period ("my 3rd period com sci class", "first period", "after lunch
// period": focus round 7, FV6-5).
const SPELLED_DOT = /(?<![\p{L}\p{N}])(?:d[\s._*-]{1,3}o[\s._*-]{1,3}t|(?<!(?:\d(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|last|next|this|that|my|your|ur|the|a|each|every|free|lunch|class|study)\s)period)(?![\p{L}\p{N}])|[([{<]\s*d\s*[)\]}>]/gu;
// An ending spelled letter by letter after " dot ": "dot c o m", "dot n e t" (FV5-6), also with "-", ".", "_" or "*" between
// the letters ("dot c-o-m", "dot c.o.m": focus round 7, FV6-4). Only an ending of this short list is joined, so "polka dot
// a b c" stays letters (FV6-5); server/messageGate.js counts these endings after a spelled dot (DOT_WORD_ENDINGS).
export const SPELLED_ENDINGS = new Set('com net org gg io ly co me tv xyz uk de fr ca ru nl au nz ie ch fm eu info biz'.split(' '));
const SPELLED_ENDING = /(?<= dot )[a-z](?:[ .\-_*][a-z]){1,3}(?![\p{L}\p{N}])/gu;
const joinEnding = (letters) => { const word = letters.replace(/[ .\-_*]/g, ''); return SPELLED_ENDINGS.has(word) ? word : letters; };
// Spacing modifier letters that print as an apostrophe, a prime, a tick or an accent on its own ("lilyart\u02BC dot com",
// "lilyart\u02C8 dot com"): no part of a word in the folded reading (focus round 7, FV6-4).
const MODIFIER_TICK = /[\u02B9-\u02BF\u02C6-\u02CF\u02D2-\u02DF]/gu;

// Every full-stop look-alike read as ".".
export const foldDots = (text) => String(text).replace(SPACING_DOT_MARK, '.').replace(ARABIC_ZERO, '.').replace(DOT_LIKE, '.').replace(BRACKETED_DOT, '.');

// An emoji's extra parts: the tag letters of a subdivision flag (England, Scotland, Wales), the presentation selectors
// and the skin-tone modifiers. The skeleton keeps only the emoji itself, one symbol, so an emoji between an @ and a
// domain counts as the one symbol a reader sees ("sam@\u{1F3F4}<tags>mail.ca").
const EMOJI_PARTS = /[\uFE0E\uFE0F]|[\u{E0020}-\u{E007F}]|[\u{1F3FB}-\u{1F3FF}]/gu;
// The skeleton of a cleaned text: full-stop look-alikes as ".", accents and other marks dropped, regional-indicator,
// negative-squared and negative-circled letters as letters, bracketed letters unbracketed, an emoji as one symbol. Case
// and letters are kept.
export const skeletonOf = (text) => unbracket(foldDots(text).normalize('NFKD').replace(/\p{M}+/gu, '').normalize('NFKC').replace(LETTER_LIKE, letterOf).replace(EMOJI_PARTS, ''));
// The folded reading of a cleaned text (cleanMessage), for the contact rules: the skeleton, lower-cased, with look-alike
// letters as Latin, a spelled "dot" as " dot " and an ending spelled after it as one word. "@" is kept.
export function foldedOf(text) {
  return foldLetters(skeletonOf(text).replace(MODIFIER_TICK, '')).replace(SPELLED_DOT, ' dot ').replace(/ {2,}/g, ' ').replace(SPELLED_ENDING, joinEnding);
}

// Scripts a reader takes for Latin when they are mixed into a Latin word, each tested on its own; Chinese, Japanese and
// Korean writing (Han, Hiragana, Katakana, Hangul, Bopomofo) is one group, which may stand with Latin in a name ("Miku\u3061\u3083\u3093").
// Any other letter is "other". Letters of the Common and Inherited scripts belong to no script.
const SCRIPT_TESTS = ['Latin', 'Greek', 'Cyrillic', 'Armenian', 'Hebrew', 'Arabic', 'Cherokee', 'Canadian_Aboriginal', 'Georgian', 'Ethiopic',
  'Runic', 'Tifinagh', 'Nko', 'Lisu', 'Coptic', 'Thai', 'Devanagari', 'Malayalam', 'Oriya', 'Myanmar']
  .map((name) => [name, new RegExp(`\\p{Script=${name}}`, 'u')]);
const CJK_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]/u;
const NO_SCRIPT = /[\p{Script=Common}\p{Script=Inherited}]/u;
function scriptOf(letter) {
  if (CJK_LETTER.test(letter)) return 'CJK';
  if (NO_SCRIPT.test(letter)) return null;
  for (const [name, re] of SCRIPT_TESTS) if (re.test(letter)) return name;
  return 'other';
}
// A word holds letters of two scripts, Latin with CJK aside (the restriction level "highly restrictive" of Unicode's
// security mechanisms, UTS #39).
function mixed(word) {
  const scripts = new Set();
  for (const letter of word.match(/\p{L}/gu) || []) {
    const script = scriptOf(letter);
    if (script) scripts.add(script);
  }
  if (scripts.size === 2 && scripts.has('Latin') && scripts.has('CJK')) return false;
  return scripts.size > 1;
}
// A word of the name mixes scripts as typed and still after the fold. Read on the skeleton: letter symbols count as the
// letters they print as.
export function mixesScripts(name) {
  return skeletonOf(String(name ?? '')).split(/\s+/).some((word) => mixed(word) && mixed(foldLetters(word)));
}
