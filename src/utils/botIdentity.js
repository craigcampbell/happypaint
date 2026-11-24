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
  '7': 't',
  // The Cyrillic and Greek letters that draw exactly like b, o and t.
  '\u043e': 'o', '\u041e': 'o', '\u03bf': 'o', '\u039f': 'o',
  '\u0432': 'b', '\u0412': 'b', '\u03b2': 'b', '\u0392': 'b', '\u042c': 'b', '\u044c': 'b',
  '\u0442': 't', '\u0422': 't', '\u03c4': 't', '\u03a4': 't',
};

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
    out += LOOKALIKES[char] ?? char;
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
 * "CoolBot", "Robot Rita", "Drawesome Team", "Fernbot". Ordinary names that
 * only contain the letters ("Abbot", "Botany", "Robin", "Fern") are fine.
 */
export function isReservedBotName(name) {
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
