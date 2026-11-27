// Look-alike characters, folded into the reading the contact rules judge (chat focus round 5, FV4-1). Pure, no I/O.
// Shared by the friend-message gate and room chat (server/messageGate.js, server/chatPipeline.js), so a word that prints
// like "gmail" or "lily.art" is read as that word whatever script its letters come from, and a mark that prints like a
// full stop is read as one. Nothing here bans a script: names and messages keep their letters; only the gate's reading
// of them is folded.
//
// foldedOf(text) is that reading. It keeps "@" and turns every full-stop look-alike into ".", then drops accents and
// other marks, folds letter symbols NFKC leaves alone (regional-indicator and negative-squared letters), lower-cases,
// and maps look-alike letters to Latin (Cyrillic, Greek, Armenian, Cherokee, Lisu, Coptic, Latin small capitals and
// Latin letters with a hook or a stroke). A spelled-out "d o t", "d.o.t" or "[d]" reads as " dot ". Digits inside an
// email provider's name ("gma1l", "h0tmail") are read by the provider rule itself (server/messageGate.js).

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
const UPPER_RE = new RegExp(`[${Object.keys(UPPER).join('')}]`, 'gu');
const LOWER_RE = new RegExp(`[${Object.keys(LOWER).join('')}]`, 'gu');
// Lower-cased, with every look-alike letter read as its Latin letter. Marks are left as they are.
export const foldLetters = (text) => String(text).replace(UPPER_RE, (ch) => UPPER[ch]).toLowerCase().replace(LOWER_RE, (ch) => LOWER[ch]);

// Full-stop look-alikes. Built from the Unicode 15.0 character names: every character whose name has FULL STOP, DOT,
// POINT, PERIOD or MIDDLE as a word, that is punctuation, a symbol or a spacing mark and that NFKC leaves alone; the
// letters that are only a dot (ARABIC BASELINE ROUND DOT, CANADIAN SYLLABICS FINAL MIDDLE DOT and RAISED DOT, LATIN
// LETTER SINOLOGICAL DOT, the Duployan dots, DEVANAGARI SIGN HIGH SPACING DOT, LISU LETTER TONE MYA TI); and round
// bullets and small circles whose names lack those words (BULLET, BLACK CIRCLE, WHITE BULLET, RING OPERATOR, Z NOTATION
// SPOT, RUNIC SINGLE PUNCTUATION, TIBETAN TSHEG, DEVANAGARI ABBREVIATION SIGN, RING POINT...). Left out: alphabets and
// syllables named DOT (HANGUL SYLLABLE DOT, YI SYLLABLE DOT), letters with a dot accent ("WITH DOT ABOVE": the accent is
// dropped with the other marks), accents named MIDDLE, format characters (cleanMessage removes them) and characters NFKC
// already turns into a full stop. Generator: scripts/lookalike-dots.py (Python 3.12's unicodedata, no network).
export const DOT_CLASS = (
  "\\u002E\\u00B7\\u0589\\u061E\\u06D4\\u0701-\\u0702\\u0887-\\u0888\\u0970-\\u0971\\u0F0B-\\u0F0C\\u1362\\u1427\\u166E\\u16EB"
  + "\\u1803\\u1809\\u18DF\\u2022\\u2027\\u2041\\u2056\\u2058-\\u205B\\u2214\\u2218-\\u2219\\u2238\\u2299\\u22A1\\u22C5"
  + "\\u22D6-\\u22D7\\u22F5\\u237F\\u23A8\\u23AC\\u25CB\\u25CF\\u25E6\\u25EC\\u2686\\u2688\\u26AA-\\u26AC\\u26FF\\u279B\\u27C7"
  + "\\u27D0-\\u27D1\\u27D3-\\u27D4\\u2981\\u2991-\\u2992\\u299D\\u29CA\\u2A00\\u2A03\\u2A15\\u2A25\\u2A2A\\u2A30\\u2A40"
  + "\\u2A51-\\u2A52\\u2A5A-\\u2A5B\\u2A66-\\u2A67\\u2A6A\\u2A6D\\u2A7F-\\u2A84\\u2A97-\\u2A98\\u2ABD-\\u2ABE\\u2AC3-\\u2AC4"
  + "\\u2B24\\u2CF9\\u2CFE\\u2E1E-\\u2E1F\\u2E2A-\\u2E2D\\u2E30-\\u2E31\\u2E33\\u2E3C\\u2E48\\u2FF2-\\u2FF3\\u3002"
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
// Regional-indicator and negative-squared letters print as letters, and NFKC leaves them alone.
const LETTER_LIKE = /[\u{1F1E6}-\u{1F1FF}\u{1F170}-\u{1F189}]/gu;
const letterOf = (ch) => String.fromCharCode(0x61 + ch.codePointAt(0) - (ch.codePointAt(0) >= 0x1F1E6 ? 0x1F1E6 : 0x1F170));
// "d o t", "d.o.t", "D O T" and "[d]", "(d)" spelled for "dot".
const SPELLED_DOT = /(?<![\p{L}\p{N}])d[\s.]{1,3}o[\s.]{1,3}t(?![\p{L}\p{N}])|[([{<]\s*d\s*[)\]}>]/gu;

// Every full-stop look-alike read as ".".
export const foldDots = (text) => String(text).replace(SPACING_DOT_MARK, '.').replace(ARABIC_ZERO, '.').replace(DOT_LIKE, '.');

// An emoji's extra parts: the tag letters of a subdivision flag (England, Scotland, Wales), the presentation selectors
// and the skin-tone modifiers. The skeleton keeps only the emoji itself, one symbol, so an emoji between an @ and a
// domain counts as the one symbol a reader sees ("sam@\u{1F3F4}<tags>mail.ca").
const EMOJI_PARTS = /[\uFE0E\uFE0F]|[\u{E0020}-\u{E007F}]|[\u{1F3FB}-\u{1F3FF}]/gu;
// The skeleton of a cleaned text: full-stop look-alikes as ".", accents and other marks dropped, regional-indicator and
// negative-squared letters as letters, an emoji as one symbol. Case and letters are kept.
export const skeletonOf = (text) => foldDots(text).normalize('NFKD').replace(/\p{M}+/gu, '').normalize('NFKC').replace(LETTER_LIKE, letterOf).replace(EMOJI_PARTS, '');
// The folded reading of a cleaned text (cleanMessage), for the contact rules: the skeleton, lower-cased, with look-alike
// letters as Latin and a spelled "dot" as " dot ". "@" is kept.
export function foldedOf(text) {
  return foldLetters(skeletonOf(text)).replace(SPELLED_DOT, ' dot ').replace(/ {2,}/g, ' ');
}
