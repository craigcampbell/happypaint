// Who is a paint bot, and which names are saved for them.
//
// One module for the server and the client, so both sides agree on the two
// facts that keep bots honest: a bot's author id always starts with "bot:"
// (the server stamps author ids, so a person can never carry one), and a
// bot's visible name always says it is a bot. People may not take a name that
// reads like a bot's.
//
// Plain ESM with no browser or Node globals. The import keeps its extension
// so Node resolves it as well as vite does.
import { BOTS } from '../data/bots.js';

export const BOT_ID_PREFIX = 'bot:';
export const GAME_BOT_SUFFIX = ':messy';

const BOT_BY_ID = new Map(BOTS.map((bot) => [bot.id, bot]));

// True for every author id the server gives a bot ("bot:pip", "bot:pip:messy").
export function isBotId(id) {
  return typeof id === 'string' && id.startsWith(BOT_ID_PREFIX);
}

// A bot's brush strokes carry ids of their own kind ("bot-<time>-<n>"), and
// only a bot's may: every screen keeps the strokes it is still receiving by
// stroke id, so a person's op under a bot's stroke id would be painted as
// more of that bot's stroke, in the bot's brush, wherever its points lie.
// The server drops such an op (server.js, the 'op' case). A browser's own
// stroke ids are "<time in base 36>-<six random characters>": eight
// characters before the dash, so one never begins with "bot-".
export const BOT_STROKE_PREFIX = 'bot-';

export function isBotStrokeId(id) {
  return typeof id === 'string' && id.startsWith(BOT_STROKE_PREFIX);
}

// True for a bot playing a Messy Bots round ("bot:pip:messy").
export function isGameBotId(id) {
  return isBotId(id) && id.endsWith(GAME_BOT_SUFFIX);
}

// 'pip' -> 'bot:pip'; with game = true -> 'bot:pip:messy'.
export function botUserId(charId, game = false) {
  return `${BOT_ID_PREFIX}${charId}${game ? GAME_BOT_SUFFIX : ''}`;
}

// 'Pip' -> 'Pip the bot'. A name that already ends with the word "bot" is
// returned as it is, so the label is never doubled.
export function botLabel(name) {
  const text = String(name ?? '').trim();
  return /(^|[^A-Za-z])bot$/i.test(text) ? text : `${text} the bot`;
}

// 'bot:pip' -> { charId: 'pip', name: 'Pip the bot', color: '#d93a22', game: false }.
// Null for anything that is not one of the four characters' ids.
export function botFromUserId(userId) {
  if (!isBotId(userId)) {
    return null;
  }
  let charId = userId.slice(BOT_ID_PREFIX.length);
  const game = charId.endsWith(GAME_BOT_SUFFIX);
  if (game) {
    charId = charId.slice(0, -GAME_BOT_SUFFIX.length);
  }
  const bot = BOT_BY_ID.get(charId);
  if (!bot) {
    return null;
  }
  return { charId: bot.id, name: botLabel(bot.name), color: bot.tag, game };
}

// ---- Names saved for the bots ----------------------------------------------

const RESERVED_WORDS = new Set([
  'bot', 'bots', 'robot', 'robots', 'paintbot', 'paintbots', 'messybot', 'messybots', 'drawesome',
]);
const CHARACTER_BOT_NAMES = new Set(BOTS.map((bot) => `${bot.name.toLowerCase()}bot`));

// Digits and signs that stand in for letters ("B0T", "R0b0t").
const LOOKALIKES = {
  '0': 'o', '@': 'o',
  '1': 'i', '!': 'i', '|': 'i',
  '3': 'e',
  '5': 's', '$': 's',
  '7': 't', '+': 't', '\u2020': 't',
  '6': 'b', '8': 'b',
  // The Cyrillic and Greek letters that draw exactly like b, o and t.
  '\u043e': 'o', '\u041e': 'o', '\u03bf': 'o', '\u039f': 'o',
  '\u0432': 'b', '\u0412': 'b', '\u03b2': 'b', '\u0392': 'b', '\u042c': 'b', '\u044c': 'b',
  '\u0442': 't', '\u0422': 't', '\u03c4': 't', '\u03a4': 't',
  // Letters with a stroke or a hook, which have no plain form of their own
  // ("b\u00f8t"), and the barred and Armenian o.
  '\u00f8': 'o', '\u00d8': 'o', '\u0275': 'o', '\u04e9': 'o', '\u04e8': 'o', '\u0585': 'o', '\u0298': 'o',
  '\u0180': 'b', '\u0243': 'b', '\u0253': 'b', '\u0185': 'b', '\u0184': 'b', '\u044a': 'b',
  '\u0167': 't', '\u0166': 't', '\u01ad': 't', '\u0288': 't',
};

// Small capitals ("\u1d18\u026a\u1d18 \u1d1b\u029c\u1d07 \u0299\u1d0f\u1d1b"): a second alphabet that reads as
// ordinary capitals and has no compatibility form.
const SMALL_CAPITALS = {
  '\u1d00': 'a', '\u0299': 'b', '\u1d04': 'c', '\u1d05': 'd', '\u1d07': 'e', '\ua730': 'f', '\u0262': 'g',
  '\u029c': 'h', '\u026a': 'i', '\u1d0a': 'j', '\u1d0b': 'k', '\u029f': 'l', '\u1d0d': 'm', '\u0274': 'n',
  '\u1d0f': 'o', '\u1d18': 'p', '\ua7af': 'q', '\u0280': 'r', '\ua731': 's', '\u1d1b': 't', '\u1d1c': 'u',
  '\u1d20': 'v', '\u1d21': 'w', '\u028f': 'y', '\u1d22': 'z',
};

// The robot face. A name that carries it says "I am a bot" without a word.
const ROBOT_SIGNS = /[\u{1f916}]/u;

// Letters drawn as signs that have no compatibility form: white-on-black
// circled and squared capitals, and the flag letters.
function signLetter(codePoint) {
  for (const first of [0x1f150, 0x1f170, 0x1f1e6]) {
    if (codePoint >= first && codePoint < first + 26) {
      return String.fromCharCode(97 + codePoint - first);
    }
  }
  return null;
}

// Compatibility forms (full-width letters and so on) become plain letters;
// accents and invisible characters are dropped.
function plainText(name) {
  return String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f\u200b-\u200f\u2060-\u2064\ufeff\u00ad]/g, '');
}

function foldLookalikes(text) {
  let out = '';
  for (const char of text) {
    out += LOOKALIKES[char] ?? SMALL_CAPITALS[char] ?? signLetter(char.codePointAt(0)) ?? char;
  }
  return out;
}

// Words of a text: split at everything that is not a letter.
function wordsOf(text) {
  return text
    .split(/[^\p{L}]+/u)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

/**
 * True when a person may not use this name because it reads like a paint
 * bot's or like Drawesome itself: "Pip the bot", "Paint Bot", "b o t", "B0T",
 * "CoolBot", "Robot Rita", "Drawesome Team", "Fernbot", or because it carries
 * the robot face. Ordinary names that only contain the letters ("Abbot",
 * "Botany", "Robin", "Fern") are fine.
 */
export function isReservedBotName(name) {
  if (ROBOT_SIGNS.test(String(name ?? ''))) {
    return true;
  }
  // A lower-to-upper case change starts a new word ("CoolBot" is "cool", "bot").
  const plain = plainText(name).replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2');
  const folded = foldLookalikes(plain);
  // Words as typed, and words after the look-alike signs are read as letters
  // ("Cool B0t" is "cool", "bot").
  for (const word of [...wordsOf(plain), ...wordsOf(folded)]) {
    if (RESERVED_WORDS.has(word)) {
      return true;
    }
  }
  const squashed = folded.replace(/[^\p{L}]+/gu, '').toLowerCase();
  return RESERVED_WORDS.has(squashed)
    || squashed.endsWith('thebot')
    || CHARACTER_BOT_NAMES.has(squashed);
}
