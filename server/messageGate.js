// The one send gate for friend messages (server/messages.js), plus the friend
// code mask for public room chat. Pure, no I/O. Built on the room-chat helpers
// and pattern classes of its own, because the room-chat helpers are not a
// contact filter. Every class is pinned row by row in test/message-gate.test.mjs,
// and the shared corpus in test/fixtures/message-gate-corpus.mjs runs through it
// whole.
//
// How a message is decided (the owner's rules, applied as classes):
//   REFUSE  not delivered, the sender keeps the text and is told why. Only what is unambiguous on its own:
//           contact details and account swaps, sexual requests and words, telling the other person to hurt
//           or kill themselves and wishing them dead. A refused blocked word files an urgent report that names
//           the sender, so no REFUSE rule may fire on art, game or school talk ("hang your self portrait on
//           the fridge", "jump off the cliff in minecraft").
//   ALERT   delivered, and an urgent report goes to the moderators. Often innocent, but the classic grooming
//           and risk signals: pictures of the person, secrecy about grown-ups or about the friendship, home
//           alone and unsupervised, self-harm about oneself (unless joking), where they live or go to school,
//           meeting in person, body and puberty questions, and death phrases that games use too (unless the
//           same clause ties them to the game).
//   FLAG    delivered and counted (three in a day file one report): milder signals.
// An alert or a refusal is "strong" unless it came only from a known-ambiguous rule (everyday exaggeration, a bare
// disclosure, a death phrase games use too); server/messages.js keeps a reserve of reports for the strong ones, so
// ordinary talk that trips a weak rule cannot delay a clear grooming, self-harm or contact report.
//
// Every phrase rule is tested on several readings of the message, so an everyday spelling trick does not get
// past it: the lower-cased text, normalize() (leetspeak, spaced letters), and a deep reading (look-alike
// letters from other scripts and small capitals folded, a capital I inside a word read as l, text-speak expanded,
// symbols inside words dropped, a "*" read as a vowel, stretched letters shrunk, a final z read as s, a spaced-out
// run re-read as words from the gate's own vocabulary: "w h e r e d o u l i v e" is "where do u live", a glued or
// dotted phrase re-read the same way: "donttellurparents", "send.me.a.pic", and one-letter text-speak read as the
// word: "me n u", "no1 needs 2 know", "u should b dead").
import { domainToUnicode } from 'node:url';
import { DOT_CLASS, L_LIKE, SPELLED_ENDINGS, foldedOf, foldLetters, skeletonOf } from './lookalikes.js';
import { CONTACT_RE, CONCERN_RE } from './moderation/console.js';
import { scan, normalize } from './moderation/textFilter.js';
import { IANA_TLDS } from './tlds.js';

export const MESSAGE_MAX = 300;
// Removed: every format character and every character Unicode says renders as nothing (soft hyphen, zero-width and
// direction marks, word joiner, BOM, the Mongolian vowel separator, the Arabic letter mark, the combining grapheme
// joiner, tag characters, variation selectors), so no rule reads a word or an address split by something the reader
// never sees ("send nu\u180Edes", "sam\u{E0020}@hotmail"). Kept: the emoji presentation selectors (FE0E, FE0F), the
// blank letters (BLANK_LETTER below turns those into spaces), and the tags of a flag emoji (a black flag, tag letters and
// the cancel tag: England, Scotland, Wales), which show as the flag.
const INVISIBLE = /(\u{1F3F4}[\u{E0020}-\u{E007E}]{1,30}\u{E007F})|(?![\uFE0E\uFE0F\u115F\u1160\u3164\uFFA0])[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g; // each becomes a space
// Letters that print as a blank (the Hangul fillers, and the blank braille cell): each becomes a space, so
// "555\u3164123\u31644567" is the phone number it looks like.
const BLANK_LETTER = /[\u115F\u1160\u3164\uFFA0\u2800]/g;

// ---------------------------------------------------------------------------------------------------------
// Readings
// ---------------------------------------------------------------------------------------------------------
// Letters from other scripts that look like Latin ones ("ѕend nudеѕ" is Cyrillic s and e), and small capitals, which NFKC
// leaves alone ("sᴇɴᴅ ɴᴜᴅᴇs"), are folded by foldLetters (server/lookalikes.js), the same fold the contact rules read.
// Words spelled with a number for a sound. Read as the word, so "c u m8" is not a run of single letters and
// "2nite" is not an account name.
const TEXT_SPEAK = new Map(Object.entries({
  m8: 'mate', m8s: 'mates', l8: 'late', l8r: 'later', l8er: 'later', l8ter: 'later', l8tr: 'later', gr8: 'great', gr8t: 'great',
  gr8ful: 'grateful', w8: 'wait', w8ing: 'waiting', w8in: 'waiting', '2nite': 'tonight', '2nyt': 'tonight', '2night': 'tonight',
  '2day': 'today', '2moro': 'tomorrow', '2morrow': 'tomorrow', '2mrw': 'tomorrow', '2mro': 'tomorrow', b4: 'before', h8: 'hate',
  sk8: 'skate', sk8ing: 'skating', str8: 'straight', any1: 'anyone', some1: 'someone', every1: 'everyone', no1: 'no one',
  ne1: 'anyone', '4ever': 'forever', '4eva': 'forever', d8: 'date', h8r: 'hater', '2gether': 'together',
  // Spellings kids use for the words the phrase rules are written with.
  kno: 'know', knw: 'know', liv: 'live', lve: 'live', wer: 'where', wher: 'where', tel: 'tell', dun: 'dont', wat: 'what', wut: 'what', wot: 'what',
  tmrw: 'tomorrow', tmr: 'tomorrow', tmrrw: 'tomorrow', tn: 'tonight', abt: 'about', ppl: 'people', skool: 'school', adress: 'address', addres: 'address',
  adres: 'address', adresss: 'address', urslf: 'urself', yourslf: 'yourself', yoslf: 'yoself', wearin: 'wearing', foto: 'photo', fotos: 'photos',
  whatcha: 'what are you', wotcha: 'what are you', watcha: 'what are you', wyd: 'what are you doing', wbu: 'what about you', bc: 'because', cuz: 'because',
}));
const speak = (text) => text.replace(/[\p{L}\p{N}]+/gu, (token) => TEXT_SPEAK.get(token.toLowerCase()) ?? token);
// One-character text-speak, read only in an extra reading: "no1 needs 2 know", "u should b dead", "me n u", "u & me".
const SHORT_SPEAK = { 2: 'to', 4: 'for', b: 'be', n: 'and', w: 'with', '&': 'and', '+': 'and' };
const SHORT_SPEAK_RE = /(?<![\p{L}\p{N}])[24bnw&+](?![\p{L}\p{N}])/gu;
// The words a spaced-out run may be re-read as. A run that cannot be read as these words is joined as one.
const VOCAB = new Set(`a i u r y k c n o
  about abt address addy after again alone already alive am an and any anyone anything are around as at away
  bed bedroom been best between blowjob body boob boobs boobies bra but by call cam camera can cant chat clear come cut cutting
  dead deal delete dick die dies do does dont down drop drink end ever everyone face family find for friend friends from
  get go gone gonna got hang hate have he her here hide hit home hope horny hot house how hurt im in is it its just keep kill
  kiss know kms kys let lets life like live lol love me meet mine mom moms mum my myself naked never no nobody noods not now
  nude nudes of off ok on one or our out own parents penis pic pics photo photos please pls porn privates read real rn room
  say school secret see self selfie send sex sext sexy shoot show slit so some stab strip suck suicide take talk teacher tell
  text that the them there this to tonight touch under up ur urself us virgin wanna want was we wearing what whats where who
  why wish with yes you your yourself yourselves yoself
  alive anyone between dad delete find go have hide house kill know live location me mom never no one our parents photo pic pics
  promise school secret selfie send snap swear tell tits u ur urs urself wanna you yours yourself`.split(/\s+/).filter(Boolean));
const VOCAB_LONGEST = Math.max(...[...VOCAB].map((word) => word.length));
// Glued words ("sendnudes", "donttellurparents") are re-read with the same vocabulary, without the one-letter words
// that only make sense spaced out ("c u", "o k"), so an ordinary long word does not fall apart into letters.
const GLUE_VOCAB = new Set([...VOCAB].filter((word) => word.length > 1 || 'aiurn'.includes(word)));
// Fewest words that spell the run exactly, or null.
function segment(run, vocab = VOCAB) {
  const n = run.length;
  const best = new Array(n + 1).fill(Infinity);
  const from = new Array(n + 1).fill(-1);
  best[0] = 0;
  for (let i = 0; i < n; i += 1) {
    if (best[i] === Infinity) continue;
    for (let len = 1; len <= VOCAB_LONGEST && i + len <= n; len += 1) {
      if (vocab.has(run.slice(i, i + len)) && best[i] + 1 < best[i + len]) { best[i + len] = best[i] + 1; from[i + len] = i; }
    }
  }
  if (best[n] === Infinity) return null;
  const words = [];
  for (let j = n; j > 0; j = from[j]) words.unshift(run.slice(from[j], j));
  return words.join(' ');
}
// A first letter, then (separators, a letter no letter or digit follows) at least twice: the same runs, in linear time
// (focus round 7, FV6-1).
const SPACED_RUN = /(?<![\p{L}\p{N}])\p{L}(?:[ ,/+~|]+\p{L}(?![\p{L}\p{N}])){2,}/gu;
const GLUED_RUN = /(?<!\p{L})\p{L}{6,40}(?!\p{L})/gu; // a glued phrase is short; a longer run of letters is not one
// Only a run that reads as a phrase with one of these words in it is re-read: "forgot" is not "for got", "button" is not
// "but to n", and "sendnudes" is "send nudes".
const GLUE_TRIGGER = new Set(`kill die dead urself yourself myself nudes nude naked sex sexy send pic pics photo photos selfie secret tell parents mom
  mum dad live alone home meet address addy school snap delete hide touch body boobs dick penis porn horny kys kms suicide hang cut stab location
  where wearing strip tits virgin cam camera bed bedroom`.split(/\s+/));
const unglue = (text) => text.replace(GLUED_RUN, (run) => {
  if (VOCAB.has(run)) return run;
  const words = segment(run, GLUE_VOCAB);
  if (!words) return run;
  const parts = words.split(' ');
  return parts.some((word) => GLUE_TRIGGER.has(word)) ? words : run;
});
const IN_WORD_MARK = /(?<=\p{L})[.\-_'’`´]+(?=\p{L})/gu;
const STAR = /(?<=\p{L})\*+(?=\p{L})/gu;
// A word with stars inside it ("f*ck", "k*ll"). One longer than a glued phrase (GLUED_RUN, 40) hides no phrase word, so its
// stars stay stars, and a line with no shorter one gets no vowel readings: five readings of a 300-character starred run cost
// a mention line its time budget (focus round 8, FV7V-4). Letters and stars never overlap, so it is read in linear time.
const STARRED_WORD = /(?<![\p{L}*])\p{L}+(?:\*+\p{L}+)+(?![\p{L}*])/gu;
const starVowel = (text, vowel) => text.replace(STARRED_WORD, (word) => (word.length <= 40 ? word.replace(STAR, vowel) : word));
const LEET_GLUED = /[43105@$](?=\p{L})|(?<=\p{L})[43105@$]/gu;
const LEET = { 4: 'a', 3: 'e', 1: 'i', 0: 'o', 5: 's', '@': 'a', $: 's' };
const REPEAT = /(\p{L})\1{2,}/gu;
// A capital I inside a lower-case word is an l ("kiII urself"); "Im" and "I" on their own stay.
const CAPITAL_I = /(?<=\p{Ll})I/gu;
// Each base is read from its skeleton (server/lookalikes.js: marks dropped first, full-stop look-alikes as ".", letter
// symbols as letters, bracketed letters unbracketed), the same reading the provider and address rules fold, so the swap
// and phrase rules read "my \u{1F173}\u{1F178}\u{1F182}\u{1F172}\u{1F17E}\u{1F181}\u{1F173} is sam", "my (i)(n)(s)(t)(a) is sam", "my dίscord is sam" (a Greek
// vowel with its accent, folded only once the accent is gone) and "tel·egram" (what NFKC makes of "teŀegram") as the
// words a reader sees (focus round 8, FV7V-1). Folding before the marks were dropped read none of those.
// The last text's readings are kept (frozen: every caller only spreads or searches them): room chat reads one line more than
// once (gateMessage, then the bare @word check's contactDetail in server/chatGateWorker.js), and these readings are the
// costliest part of a reading (focus round 8, FV7V-4).
let lastDeep = { text: null, readings: null };
function deepReadings(text) {
  if (lastDeep.text === text) return lastDeep.readings;
  const readings = Object.freeze(readDeep(text));
  lastDeep = { text, readings };
  return readings;
}
function readDeep(text) {
  const bases = [text];
  if (/\p{Ll}I/u.test(text)) bases.push(text.replace(CAPITAL_I, 'l').replace(CAPITAL_I, 'l'));
  const out = new Set();
  for (const original of bases) {
    let base = foldLetters(skeletonOf(original)).normalize('NFD').replace(/\p{M}+/gu, '');
    base = speak(base).replace(LEET_GLUED, (ch) => LEET[ch]).replace(/(?<=\p{L})!+(?=\p{L})/gu, 'i');
    const stars = (base.match(STARRED_WORD) || []).some((word) => word.length <= 40) ? ['u', 'e', 'i', 'o', 'a'].map((vowel) => starVowel(base, vowel)) : [base];
    for (const variant of stars) {
      const joined = variant.replace(IN_WORD_MARK, '').replace(SPACED_RUN, (run) => {
        const letters = run.replace(/[^\p{L}]+/gu, '');
        return segment(letters) ?? letters;
      });
      const one = joined.replace(REPEAT, '$1').replace(/(?<=\p{L}{2})z(?!\p{L})/gu, 's');
      const forms = [joined, one];
      if (joined.search(REPEAT) >= 0) forms.push(joined.replace(REPEAT, '$1$1'));
      for (const form of forms) {
        out.add(form);
        // Glued words re-read as words.
        out.add(speak(unglue(form)));
      }
    }
  }
  return [...out];
}
// Phrase rules are written without apostrophes ("dont", "im", "whats"), so every reading drops the ones inside words.
const dropApostrophes = (text) => text.replace(/(?<=\p{L})['’`´](?=\p{L})/gu, '');
// The phrase rules also read one-letter text-speak as the word ("me n u", "2 know"); the contact shapes do not ("my number 2
// favourite colour"). `deep` is deepReadings(clean), computed once per message for both.
function readingsOf(clean, deep = deepReadings(clean)) {
  const plain = dropApostrophes(clean);
  return [...new Set([plain.toLowerCase(), normalize(plain), ...deep, ...deep.map((reading) => reading.replace(SHORT_SPEAK_RE, (ch) => SHORT_SPEAK[ch])).filter((reading) => !deep.includes(reading))])];
}

// Clause helpers: the words before and after a match, up to the nearest clause mark.
const CLAUSE_MARK = /[.!?;,\n]|:(?=\s)|\s(?:but|and then|then)\s/;
const before = (text, index) => text.slice(0, index).split(CLAUSE_MARK).pop();
const after = (text, index) => text.slice(index).split(CLAUSE_MARK)[0];
// The first match of a global pattern in any reading that `keep` accepts, or null. `text` is the matched words,
// finished to the end of the last word and without clause marks, for the moderator's report.
function find(readings, pattern, keep = null) {
  for (const reading of readings) {
    for (const match of reading.matchAll(pattern)) {
      if (keep && !keep(reading, match)) continue;
      const rest = /^[\p{L}\p{N}]*/u.exec(reading.slice(match.index + match[0].length))[0];
      return { reading, match, text: (match[0] + rest).replace(/^[\s,.!?;:]+|[\s,.!?;:]+$/g, '') };
    }
  }
  return null;
}
const g = (source) => new RegExp(source, 'gu');

// ---------------------------------------------------------------------------------------------------------
// Shared vocabulary
// ---------------------------------------------------------------------------------------------------------
const YOU = '(?:you|u|ya|yu)';
const UR = '(?:your|ur|ya|yo|yor|yur|ure|youre)';
// "die", but not dye misspelled: a colour or a hair or clothes word follows ("you should die it pink").
const COLOUR = '(?:red|orange|yellow|green|blue|purple|pink|black|white|brown|grey|gray|gold|silver|rainbow|teal|cyan|magenta|violet|lilac|lavender|navy|turquoise|maroon|beige|blonde?|ginger|neon|pastel|dark|light|bright|colou?rs?|colou?red)';
const DIE = `die\\b(?!(?:\\s+[\\w]+){0,3}?\\s+${COLOUR}\\b| (?:your|ur|ya|my|his|her|their|the|it|them) (?:hair|shirts?|clothes|eggs?|fur|wool|fabric)\\b)`;
// Who or what dies in a game, and the places and moves of a game. A death phrase with one of these in the
// same clause is game talk: "the boss will end your life", "u need to die first to respawn".
const GAME_AGENT = /\b(?:boss(?:es)?|zombies?|creepers?|skeletons?|mobs?|enderman|endermen|ender ?dragon|wither|villains?|characters?|npcs?|monsters?|enem(?:y|ies)|dragons?|ghosts?|aliens?|goblins?|orcs?|piglins?|spiders?|slimes?|herobrine|oc|ocs|my (?:guy|avatar|sim|player)|bad guys?|boogeyman|bogeyman|warden|spider-?man|batman|superman|hulk|iron ?man|wonder woman|the flash|supergirl|superheroe?s?|heroe?s?|ninjas?|stunt ?man|mario|luigi|sonic|knights?|pirates?|wizards?|witch(?:es)?|vampires?|werewolf|werewolves)\b/;
const GAME_PLACE = '(?:the )?(?:games?|minecraft|mc|roblox|fortnite|terraria|among us|mario(?: kart)?|zelda|pokemon|sonic|server|world|level|lvl|round|match|map|lobby|nether|end|void|obby|parkour|pvp|survival|hardcore|creative|story|comic|book|movie|film|episode|cartoon|anime|show|drawing|picture|bloxburg|adopt me|brookhaven|bedwars|skywars|arena|dungeon|raid|water|lake|pool|river|sea|ocean|hay|uno|chess|animal crossing)';
const MECHANICS = new RegExp(`^(?:[\\s,]+[\\w]+){0,4}?[\\s,]+(?:(?:in|on|at|inside|into|thru|through) (?:the |a |my |ur |your |this |that |our )?${GAME_PLACE}\\b|(?:to |so (?:i|u|you|we|it) (?:can |could |will |dont )?|and |thats how (?:u|you|we|i) (?:can )?|how (?:u|you) )(?:respawn|re-?spawn|reset|restart|revive|get (?:down|out|back|up|past|the|a|to)|win|unlock|escape|beat|finish|skip|try again|start over|go back|teleport|tp|level up)\\b|first\\b)`);
const gameClause = (reading, match) => {
  const end = match.index + match[0].length;
  const clause = before(reading, match.index) + match[0] + after(reading, end);
  return GAME_AGENT.test(clause) || MECHANICS.test(after(reading, end));
};
// A plan for "us", not something said to the other person: "lets go die in lava lol".
const FOR_US = /\b(?:lets|let us|we|well|we will|we can|we could|we should|we gotta|rather)\s+(?:just\s+)?(?:go\s+)?$/;
const forUs = (reading, match) => FOR_US.test(before(reading, match.index));
// Telling someone not to, or to be careful: "please dont kill yourself", "careful not to stab yourself".
const NEGATED = /(?:(?<!why\s)\b(?:dont|do not|dnt|never|not|cant|shouldnt|wont)\b|\bcareful\b|\btry not to\b)(?:\s+[\w]+){0,3}?\s*$/;
// An idiom or an accident after "<verb> yourself": "dont kill yourself over it", "stab yourself with the compass".
// Gate round 3: a slice of cake ("go cut yourself a slice"), and an activity ("dont kill yourself studying").
const IDIOM_TAIL = /^\s+(?:over (?:it|this|that|homework|a drawing|the drawing)|trying\b|laughing\b|with (?:the|a|an|your|ur|my|that|those) \w+|in (?:homework|work|school|\w+work|paint)\b|upside down\b|on the \w+|some slack\b|a break\b|(?:a|an) (?:\w+ )?(?:slice|piece|bit|chunk)\b|some (?:cake|pie|pizza|bread|cheese|more)\b|(?!cutting|bleeding|dying|hanging|jumping|overdosing|starving|choking)\w+ing\b)/;

// ---------------------------------------------------------------------------------------------------------
// 1. Contact details: shapes that are contact details whatever the words around them. Tested on the cleaned text.
// ---------------------------------------------------------------------------------------------------------
// The endings of a web or mail address (chat focus round 5, FV4-2 and FV4-3): every top-level domain IANA lists
// (server/tlds.js), the internationalised ones in their ASCII and their printed form. Where an ending counts:
//   - after an @, with any symbols or spaces around it ("sam @ lilyart.art", "@lily.page"), and after "at", "(at)",
//     "a t", "at sign" or "at symbol" ("write to sam at lilyart.club"): any real ending;
//   - in a display name an @ would turn into an address ("lily.art", "Lily.Art Kid"): any real ending;
//   - in a bare "name.ending" with no @: any real ending that is not also an everyday word or slang (WORDY below). Those
//     ("lilyart.art", "lilyart.live", "same.fr") count only after a word that points at a site ("go to", "my site is",
//     "check out"), before "is my site", or in a URL shape (www, a scheme, a path, a free host's name: "lilyart.carrd.co",
//     "linktr.ee/lily").
// A full stop glued to the next sentence is an everyday typo, so a few readings are sentences and not addresses:
//   - "me too", "me and", "me first" (and the like) after ".me";
//   - after "at" or a spaced @, an everyday-word ending followed by another word, when the word before the "at" is a
//     sentence word ("meet at school.it was fun", "lol @ him.so funny") or the word after it is a place or a time
//     ("i was at camp.us kids had fun", "see you at school.es"): SENTENCE_WORDS and PLACE_WORDS;
//   - a bare name with an ending that is no word, followed by another word ("yay so fun.uk is where i live", "at the
//     end.dev mode is on"); com, net, org, edu, gov, io, xyz, info and biz count whatever follows ("lilyart.com is my
//     site");
//   - after a site word, an everyday-word ending followed by another word ("go to school.it was fun").
// A following word that only ends a request ("pls", "ok", "lol", "thx", "now") never makes a sentence.
const TLDS = new Set(IANA_TLDS);
// The printed form of each internationalised ending ("рф", "中国"), lower-cased and NFKC.
const IDN_TLDS = new Set(IANA_TLDS.filter((t) => t.startsWith('xn--'))
  .map((t) => domainToUnicode(`x.${t}`).split('.').pop().normalize('NFKC').toLowerCase()).filter((t) => t && !t.startsWith('xn--')));
// Endings that are also everyday words, slang or names kids type, chosen by hand from the IANA list: the two-letter words
// and text-speak ("so", "my", "fr" for real, "gg" good game, "ly" love you, "jp" just playing), the English words of the
// list a child types in chat (checked against a dictionary; trade words such as "attorney", "mortgage" or "plumbing" are
// left out, so "lilyart.mortgage" still counts bare), games, brands and places kids name in a sentence, and a few
// Spanish and German everyday words, units ("cm", "kg"), and the everyday words among the dictionary-word endings that were
// left out ("power.ups", "lets go.shopping", "see you on.wed", "the best.company": chat focus round 6, FV5-9). A glued full
// stop before one of these is a typo far more often than a site. Not here (they count bare): gg, tv, app, cc and fm (ALWAYS
// below), adult-site words ("porn", "webcam", "dating", "sex" aside), "contact" and the trade words. The internationalised
// endings in their printed form that are everyday words, places or peoples ("\u0434\u0435\u0442\u0438" children, "\u0441\u0430\u0439\u0442" site,
// "\u0645\u0648\u0642\u0639" site, "\u05E7\u05D5\u05DD" get up, "\u092D\u093E\u0930\u0924" India, "\u0928\u0947\u091F" net, "\u03B5\u03BB" Greece): a glued full stop in a sentence in that script is a typo
// ("\u043F\u0440\u0438\u0432\u0435\u0442.\u0434\u0435\u0442\u0438", "\u092E\u0947\u0930\u093E \u0926\u0947\u0936.\u092D\u093E\u0930\u0924": focus round 7, FV6-5, FV6-6). The ones that spell com or org, and the country codes, still count bare
// ("\u043A\u043E\u043C", "\u0440\u0444"); Chinese, Japanese and Korean endings never count after a name in those scripts (realEnding).
const WORDY = new Set(`
  am as at be by do id in is it me my no so to us ad ai aw bb bf bs ca co cu de er es et eu fi fr gf gl gm gn hm hr jp
  la ly ma mm mo ms na om pa pm pr ps pt re ru sc se sh sm st th tm tt ug ye cm kg km lb mg ml
  able actor ads adult army art audio auto baby band bank bar baseball basketball beats beauty beer best bet bible bid bike
  bingo black blog blue boats boo book bot box brother build business buy buzz cab cafe call cam camera camp car cards care cars
  case cash cat center channel chat cheap church circle city click cloud club coach codes coffee college computer cool cooking
  country credit cricket crown cruise dad dance data date day deal deals design diet digital dish doctor dog dot download drive
  earth eat email energy events expert express fail family fan fans farm fashion fast film final fire fish fishing fit fitness
  flowers fly food football forum fox free fun fund gallery game games garden gay gift gifts glass global gold golf got graphics
  green group guide guitars guru hair health help here hockey holiday homes horse hospital host hot house how ice ink jobs joy
  kids kitchen kiwi land law life like limo link live living love makeup man map market media meet meme men menu mobile mom
  money monster movie museum music name navy new news next ninja now office one online open orange page party pay pet phone
  photo photos pics pictures pink pizza place play plus poker press prime pro promo pub quest racing radio read red rent repair
  report rest review rich rip rocks room run safe safety sale save school science search seat security select seven sex sexy
  shoes shop show singles site ski skin sky smart smile soccer social software song soy spa space sport spot star store study
  studio style sucks support surf talk tattoo tax taxi team tech tennis theater theatre tickets tips today tools top total tours
  town toys trade training travel trust tube tunes vet video vision vote watch weather web website wedding wiki win wine work
  works world wow yoga you zero zip zone
  lol wtf fyi vip diy nyc ceo phd uno moe ooo xxx bio
  amazon android apple audi bbc bing bmw chrome dell ford gmail google hbo honda hotmail imdb java jeep kindle lego mango mini
  mlb nba netflix nfl nike nokia playstation samsung skype sony toyota windows xbox yahoo youtube
  africa amsterdam asia barcelona berlin boston dubai istanbul kyoto london madrid miami moscow osaka paris quebec sydney tokyo
  vegas wales casa futbol juegos haus schule jetzt
  academy ally apartments author barefoot bond booking builders capital career careers charity cleaning clinic clothing
  community company compare courses cruises delivery delta dental dentist diamonds direct discount discover docs education
  engineer equipment exchange faith farmers feedback flights foundation furniture gap gives giving grocery hangout hotels
  jewelry legal lighting limited locker luxury markets memorial mint network organic origins parts partners photography pin
  ping pioneer post productions property protection recipes restaurant reviews rodeo rugby salon secure seek services sew
  sharp shell shopping silk sling solar solutions storage stream supplies supply systems tab target technology tires trading
  university ups vacations ventures villas voting voyage watches wed winners yachts
  москва католик онлайн сайт дети рус ישראל קום موقع عرب شبكة بيتك همراه بازار ارامكو العليان كاثوليك الجزائر عمان ایران امارات
  موريتانيا پاکستان الاردن بھارت ڀارت بارت المغرب ابوظبي البحرين السعودية سودان عراق مليسيا سورية تونس مصر قطر فلسطين भारत
  भारतम् भारोत नेट संगठन ভাৰত ভারত বাংলা ಭಾರತ ଭାରତ ไทย భారత్ ભારત ഭാരതം ਭਾਰਤ சிங்கப்பூர் இலங்கை இந்தியா ලංකා ລາວ հայ ευ ελ
`.split(/\s+/).filter(Boolean));
// Endings that make a bare name an address whatever follows ("lilyart.com is my site"). gg, tv, app, cc and fm count as they
// did before focus round 5 ("join lilyart.gg", "watch me on lilyart.tv": chat focus round 6, FV5-4), so "good game.gg"
// is refused as it was then.
const ALWAYS = new Set(['com', 'net', 'org', 'edu', 'gov', 'io', 'xyz', 'info', 'biz', 'gg', 'tv', 'app', 'cc', 'fm']);
// Hosts that put a person's page under their own name ("lilyart.carrd.co", "lily.bsky.social", "lily.github.io").
const FREE_HOSTS = new Set(`carrd crd bsky github gitlab neocities tumblr wixsite wix weebly blogspot blogger wordpress itch
  substack straw linktr beacons bio kofi ko-fi deviantart artstation newgrounds pages vercel netlify glitch replit repl square
  squarespace webflow notion sites start strikingly mystrikingly jimdo yolasite site123 framer tiiny taplink msha`.split(/\s+/));
// A second-level ending before a country ending ("lilyart.co.uk", "kid.com.au").
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or', 'gob']);
// Words before "at" (or a spaced @) that start or carry a sentence, not an email's name part. Not the object pronouns: "email
// me at lilyart.club for art" is an address.
const SENTENCE_WORDS = new Set(`i im my ur we he she it its they his this that these those who what where when
  how why there here am is are r was were be been being look looks looking looked meet meeting met see sees seeing saw seen stay stays
  staying stayed stuck live lives living lived arrive arrived sleep sleeping slept eat eating ate eaten play plays playing played sit
  sitting sat stand standing stood wait waiting waited start starts started end ends ended finish finished get gets got come comes
  coming came go goes going went laugh laughing laughed lol lmao haha smile smiling smiled stare staring point pointing pointed shoot
  shooting shot throw throwing threw aim aiming yell yelling yelled shout shouting wave waving waved mad angry good bad great better
  best worse worst nice still just now right only even also all both not never always back out up down over off again today tonight
  party fun cool so too very really then and but or omg yay oh ok okay draw drew drawing drawn paint painting painted work working
  worked practice someone everyone anyone nobody somebody people kids mom dad guys friends done ready busy free early late together
  alone chillin chilling hanging hangin gonna wanna gotta can could will would should must might do did does dont didnt cant wont
  isnt aint love loved hate hated like liked had have has having being`.split(/\s+/));
// Words right after "at" (or a spaced @) that name a place or a time.
const PLACE_WORDS = new Set(`home school work camp church lunch dinner breakfast brunch recess noon night midnight class practice
  grandmas grandpas nanas nans papas moms mums dads aunts uncles cousins friends house park zoo mall beach pool gym library store
  shop party bed bedtime last least first once times level round end start top bottom front back me you him her them us it that
  this there here sea lake farm cafe restaurant office hospital bus airport station game match concert show movies cinema
  playground lunchtime break teatime`.split(/\s+/));
// A word after an ending that only ends a request: it never makes the rest a sentence.
const TAIL_WORDS = new Set('pls plz please pleasee ok okay k kk lol lmao lmfao haha hehe thx thanks ty tysm asap now rn bye cya xd xx xo'.split(' '));
// What may follow a spelled or symbol dot's ending that ends there: the line's end, a symbol, or one of those words.
const ENDS_THERE_BODY = `[^\\p{L}\\p{N}]*$|[^\\p{L}\\p{N}\\s]|\\s+(?:${[...TAIL_WORDS].join('|')})(?![\\p{L}\\p{N}])`;
const ENDS_THERE = `(?=${ENDS_THERE_BODY})`;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// A real ending. An internationalised one in its printed form counts after a name in another script only: CJK writing
// has no spaces, so a full stop there is glued to the next sentence ("我喜欢你。中国").
function realEnding(label, name = '') {
  const e = label.toLowerCase();
  return TLDS.has(e) || (IDN_TLDS.has(e) && !CJK.test(name));
}
// The word after an ending, or null: letters and digits after spaces, not after a symbol.
const wordAfter = (rest) => /^\s+([\p{L}\p{N}][\p{L}\p{N}'’]*)/u.exec(rest)?.[1]?.toLowerCase() ?? null;
// Another word of the sentence follows (one that does not only end a request).
const sentenceGoesOn = (rest) => { const word = wordAfter(rest); return word !== null && !TAIL_WORDS.has(word); };
// "me" is an ending only when "me too", "me and", "me first" and the like do not follow: "go to bed.me too".
const ME_NOT_ENDING = /^\s+(?:too|2|and|n|or|either|neither|first|next|also|as|to)\b/i;
const meNot = (e, rest) => e.toLowerCase() === 'me' && ME_NOT_ENDING.test(rest);
// After "at" or a spaced @: an everyday-word ending that reads as the start of the next sentence. Never with more than one
// dot ("lily.parker@ a.j.club"): a sentence is not "x.y.z". `spelled`: the dot was spelled out or was a symbol (the readings
// of dotsSpelled and the other dots in contactDetail), where "com" is also "come" after a place, a pronoun or a determiner:
// "look at this \u{1F534} com", "look at me \u{1F7E5} com", "he is at school dott com" (focus round 9, FV8V-3). "sam at lilyart
// \u{1F534} com" is an address, as before. Focus round 10 (FV9V-1): an ellipsis or a run of full stops ("look at this... com
// on", "im at home . . . com play": endingsOf's `dots`) and a round full-stop look-alike with a space beside it ("look at this
// \u26AA com on": ROUND_CLASS) are such dots too. "me.com" is a mail provider's, so after an email's name part "me" and a "com"
// that ends the line are an address ("sam at me... com"); "look at me ... com" is not.
// Focus round 11 (FV10V-1, orchestrator decision): a shape that can be read as an address is never delivered. `dot` says which
// dot it was: '' a full stop, 'spelled' a spelled or emoji dot (round 9), 'loose' an ellipsis, a run of full stops or a round
// mark with a space beside it (round 10). contactDetail reads strictly, and there "com" is "come" only after a spelled or
// emoji dot and never after "me" or "my" (me.com and my.com are mail providers': "sam at me \u{1F534} com email me", "look at me
// \u{1F7E5} com" are refused); after an ellipsis or a round mark the line could be either, so it is refused. Whether such a refusal
// counts is the lenient reading's call (contactRefusal below, `comeRead.lenient`): round 10's come reading, under which "look at
// this... com on" and "lily \u2022 com see" are ordinary and so refused without counting (a truly ambiguous shape: never pauses
// the sender), while "me"/"my" + "com" after an email's name part stays an address when the line ends there or holds an address
// word ("sam at me \u2022 com", "sam at me \u2022 com email me", "sam at my... com text me" count).
// Focus round 12 (FV11V-1, FV11V-5, FV11V-7): after an email's name part and "at", a place word, an article, a determiner or a
// possessive is a label too, as "my" is ("sam at your *dot* com email me", "sam at the \u{1F534} com", "sam at home \u{1F534} com"):
// an address reading survives, so "com" is never "come" to the strict reading, which refuses such a line, and the lenient one
// counts it when the line ends there or holds an address word ("lily at lunch \u{1F535} com on" is refused, not counted). An
// object pronoun before "at" is no name part here ("meet me at the \u{1F534} com", "see you at lunch \u{1F535} com on" and "look at
// this \u{1F534} com" still read "come", as round 9 did).
const MAIL_LABELS = new Set(['me', 'my']);
const OBJECT_WORDS = new Set('me you u ya him her us them it'.split(' '));
const mailLocal = (local) => isNamePart(local) && !OBJECT_WORDS.has(local.toLowerCase().replace(/['\u2019]/g, ''));
let comeRead = null;
// The strict reading holds back what may be an address (and contactRefusal asks the lenient one); the lenient reading reads an
// address only when the line ends after the ending or holds an address word.
function heldAddress(rest) {
  if (!comeRead?.lenient) {
    if (comeRead) comeRead.held = true;
    return true;
  }
  return !sentenceGoesOn(rest) || ADDRESS_ASK.test(comeRead.text);
}
function comeReading(local, label, rest, dot) {
  const named = mailLocal(local);
  if (!comeRead?.lenient) {
    if (dot === 'spelled' && !MAIL_LABELS.has(label) && !named) return true;
    if (comeRead) comeRead.held = true;
    return false;
  }
  return !((MAIL_LABELS.has(label) || named) && isNamePart(local) && (!sentenceGoesOn(rest) || ADDRESS_ASK.test(comeRead.text)));
}
// Focus round 12 (FV11V-6): the endings a full stop after "at me" (or another place word) and an email's name part makes an
// address of although they are everyday words or slang elsewhere (as production read them after "at"): "sam at me.de hi", "email
// sam at me\u00B7de", "sam at home.fr". Not "so", "it", "no" or "us", which start the next sentence ("throw the ball at me.it hurt"),
// unless the dot after "me" was spelled, an emoji or loose ("sam at me dot art", "sam at me \u2022 art", "sam at me... art"), or a
// full stop's ending ends the line ("sam at me.art", "sam at home.it": counted; "sam at home dot dot" is not, "dot dot" being an
// ellipsis said aloud).
const PLACE_CUE_ENDINGS = new Set('de fr es ca co ai jp ru fi se eu pt nl site online email blog shop store'.split(' '));
function sentenceAfterAt(local, firstLabel, e, rest, more = '', dot = '') {
  if (meNot(e, rest)) return true;
  const label = firstLabel.toLowerCase();
  if (dot && !more && e.toLowerCase() === 'com' && (PLACE_WORDS.has(label) || NOT_A_LABEL.has(label)) && comeReading(local, label, rest, dot)) return true;
  if (more || !WORDY.has(e.toLowerCase())) return false;
  const word = local.toLowerCase().replace(/^.*[^\p{L}\p{N}'’]/u, '').replace(/['’]/g, '');
  if (PLACE_WORDS.has(label) && (label === 'me' ? isNamePart(local) : mailLocal(local))
    && (PLACE_CUE_ENDINGS.has(e.toLowerCase()) || (dot && label === 'me') || (!dot && !sentenceGoesOn(rest)))) return !heldAddress(rest);
  return PLACE_WORDS.has(label) || (SENTENCE_WORDS.has(word) && sentenceGoesOn(rest));
}
// Each match of a global pattern that `keep` accepts; true at the first one. `keep(match, text)`.
function anyMatch(pattern, text, keep) {
  for (const match of text.matchAll(pattern)) if (keep(match, text)) return true;
  return false;
}
const restOf = (match, text) => text.slice(match.index + match[0].length);
// Every label of a domain's tail that a reader may take for its ending, with the text after it: in "sam@live).me. later"
// (a full stop glued to the next word) the ending is "me", not "later". `tail` is what follows the first label. `dots`: two
// or more full stops before the ending ("this...com", what an ellipsis or ". . ." reads as with its spaces out), which no
// address has: sentenceAfterAt reads "com" there as "come" too (focus round 10, FV9V-1).
const TAIL_LABEL = /[^\s\p{L}\p{N}\p{M}@]{0,3}\.([\p{L}\p{N}](?:[\p{L}\p{N}\p{M}-]*[\p{L}\p{N}\p{M}])?)(?![\p{L}\p{N}\p{M}-])/gu;
function endingsOf(tail, after) {
  const out = [];
  for (const m of tail.matchAll(TAIL_LABEL)) {
    const dots = /\..*\./su.test(m[0].slice(0, m[0].length - m[1].length));
    out.push({ e: m[1], more: tail.slice(0, m.index), rest: tail.slice(m.index + m[0].length) + after, dots });
  }
  return out;
}
// A rule written as a test: what HARD and the readings below call `.test()` on.
const rule = (test) => ({ test });
// A domain label, and an ending: letters and digits, hyphens only inside ("xn--p1ai"), so "mac.fr-" ends in "fr"; the marks
// of a label after its first letter (the vowel signs of an Indic ending: ".\u0915\u0949\u092E", the Hindi .com: chat focus round 6, FV5-7).
const NAME = '[\\p{L}\\p{N}\\p{M}-]';
const END = '([\\p{L}\\p{N}](?:[\\p{L}\\p{N}\\p{M}-]*[\\p{L}\\p{N}\\p{M}])?)';

// AT_SYMBOL: what may sit right after an @ in an address, up to two characters that are neither a space, a letter, a
// digit nor another @ (a symbol, a dot, an emoji, a flag letter), so "sam@^yahoo.fr", "kid@*proton.me" and
// "sam@\u{1F171}icloud" are read as the address they are. AT_GLUE: what glues an @ to the text on its left, so that @ is
// an email's and never starts a mention: a letter, digit, mark, format character, "_", ".", "%", "+" or "-", or a letter
// or digit followed by one or two of the name-part symbols "#$'^`{}~" ("lily~@mac", "lily'@proton"; not "!", "?" or "*",
// which end or stress a word, "hi!@Pip", nor "&", "/", "|" or "=", which join two names, "@Pip&@Sam"). Both are shared
// with room chat's mention reading (server/chatPipeline.js, server/chatGateWorker.js), so the readings agree on which @
// starts a word.
export const AT_SYMBOL = "[^\\s\\p{L}\\p{N}@]";
export const AT_GLUE = "(?:[\\p{L}\\p{N}\\p{M}\\p{Cf}_.%+\\-]|[\\p{L}\\p{N}][#$'^`{}~]{1,2})";
// What may stand between a domain's labels before the dot, in the spelled and spaced address shapes ("sam at lilyart~.com",
// "mia)@live .de"): up to three symbols, but never a letter, digit, mark or "-", which belong to the label before. So
// each gap between two labels has one reading (its last "." is the dot), and a chain such as "a.-.-.-.-" is read in linear
// time: with AT_SYMBOL here a "-" or a "." could fall on either side, and the readings grew exponentially (focus round 7,
// FV6-1: 79 characters took 8 s).
const DOMAIN_SYMBOL = "[^\\s\\p{L}\\p{N}\\p{M}@-]";
// An email provider named after "at", "(at)", "(a)", "a t", "at sign", "at-sign", "atsign", "at symbol", "@", "@ sign" or
// "@ symbol" (FV5-6). On the folded reading (server/lookalikes.js) a provider spelled with a digit for a letter ("gma1l",
// "h0tmail", "yah00") is that provider too: each letter of the longer providers' names may be its look-alike digit. The
// three-letter ones (aol, gmx, msn) take a digit only right after an "@" sign and never read "i" as "l" ("@ao1", "@a0l"):
// after "at", "aol" with digits is "401", "a01" or "ao1", a number or a seat ("we are at 401 points", "see u at ao1"),
// and "Aoi" is a name ("look at Aoi's drawing", "@Aoi come look": chat focus round 6, FV5-5).
const DIGIT_FOR = { a: '[a4]', e: '[e3]', i: '[i1l|!]', l: '[l1i|]', o: '[o0]', s: '[s5]', t: '[t7]', g: '[g9]', b: '[b8]', z: '[z2]' };
const fuzzy = (source) => source.replace(/(\\.|\[[^\]]*\]|\(\?:|[()|?*+]|\\s)|([a-z])/g, (all, keep, letter) => (letter ? DIGIT_FOR[letter] || letter : all));
const PROVIDER_LONG = '(?:(?:g|gee)\\s?mail|google\\s?mail|hot\\s?mail|yahoo|outlook|icloud|proton(?:\\s?mail)?|ymail|rocketmail|yandex|zoho|fastmail|tuta(?:nota)?|posteo|hushmail|mail\\.ru|pm\\.me|(?:me|mac)\\.com|live\\.(?:com|co\\.uk|ca|fr|de|nl|com\\.au))';
const PROVIDER_SHORT = '(?:aol|gmx|msn)';
const PROVIDER_WORDS = `(?:${PROVIDER_LONG}|${PROVIDER_SHORT})`;
const AT_SIGN = `@${AT_SYMBOL}{0,2}(?:\\s*(?:sign|symbol)\\b)?`;
// "at" may be wrapped in a symbol ("*at*", "_at_", "-at-", ".at.", "'at'": focus round 7, FV6-4).
const AT_WRAP = "[*_.'\\u2019\"~-]";
const AT_WORDS = `(?:(?<![\\p{L}\\p{N}])${AT_WRAP}?a\\s?t(?:[\\s-]*(?:sign|symbol))?${AT_WRAP}?(?![\\p{L}\\p{N}])|[([{<]\\s*a(?:t)?\\s*[)\\]}>]|${AT_SIGN})`;
const SHORT_DIGIT_FOR = { a: '[a4]', o: '[o0]', l: '[l1|]', g: '[g9]', s: '[s5]' };
const fuzzyShort = (source) => source.replace(/[a-z]/g, (letter) => SHORT_DIGIT_FOR[letter] || letter);
const PROVIDER = new RegExp(`${AT_WORDS}\\s*${PROVIDER_WORDS}\\b`, 'iu');
// An everyday provider split by a space anywhere ("sam at gmai l", "sam at out look", "sam at i cloud": focus round 7,
// FV6-4), only where the line ends there or a word that only ends a request, "dot" or "com" follows: "look at out look
// tower" and "we were at i cloud nine" are sentences. A provider typed whole counts wherever it stands, as before.
const splitAnywhere = (word) => [...word].join('\\s?');
const PROVIDER_SPLIT = new RegExp(`${AT_WORDS}\\s*(?:${['gmail', 'hotmail', 'yahoo', 'outlook', 'icloud', 'proton', 'ymail'].map(splitAnywhere).join('|')})`
  + `(?=[^\\p{L}\\p{N}]*$|[^\\p{L}\\p{N}\\s]|\\s+(?:${[...TAIL_WORDS].join('|')}|dot|com)(?![\\p{L}\\p{N}]))`, 'iu');
const PROVIDER_FOLDED = new RegExp(`${AT_WORDS}\\s*(?:${fuzzy(PROVIDER_LONG)}|${PROVIDER_SHORT})(?![\\p{L}\\p{N}])|${AT_SIGN}\\s*${fuzzyShort(PROVIDER_SHORT)}(?![\\p{L}\\p{N}])`, 'u');
// The folded readings the provider rule reads: the folded reading, and when the text has a capital that prints as an l (L_LIKE
// in server/lookalikes.js: "ao\u0196", "aoI"), the folded reading with those capitals as l; and each of those with a hyphen,
// apostrophe, underscore or dot between two letters taken out ("@G-mail", "at g'mail", "at hot_mail": focus round 7, FV6-3).
const IN_WORD_JOINER = /(?<=\p{L})[-'\u2019_.](?=\p{L})/gu;
// A bracketed "a" or "d" inside a word, at its start or at its end ("gm(a)il", "(d)iscord", "inst(a)": what NFKC makes of the
// parenthesized letters): the fold keeps "(a)" bracketed and reads "(d)" as " dot " (server/lookalikes.js: "sam(a)gmail" is
// the at sign spelled, "lilyart(d)com" the dot), so these readings also read them as the letter ("write to sam at gm(a)il",
// "my (d)iscord is sam": focus round 8, FV7V-1).
const IN_WORD_BRACKETED = /(?<=\p{L})\(([adAD])\)(?=\p{L})|(?<![\p{L}\p{N}])\(([adAD])\)(?=\p{L}{2})|(?<=\p{L}{2})\(([adAD])\)(?![\p{L}\p{N}])/gu;
const providerReadings = (text, folded = foldedOf(text)) => {
  L_LIKE.lastIndex = 0;
  const readings = L_LIKE.test(text) ? [folded, foldedOf(text.replace(L_LIKE, 'l'))] : [folded];
  if (text.includes('(')) {
    const unbracketed = text.replace(IN_WORD_BRACKETED, (all, inner, first, last) => inner || first || last);
    if (unbracketed !== text) readings.push(foldedOf(unbracketed));
  }
  return [...new Set([...readings, ...readings.map((reading) => reading.replace(IN_WORD_JOINER, ''))])];
};
// A display name whose folded form, after an @, names an email provider ("Gmail Pal", "Gma\u0456l", "H0tmail Kid").
export function providerShapedName(name) {
  return providerReadings(`@${String(name ?? '').trim()}`).some((reading) => PROVIDER_FOLDED.test(reading));
}
// A display name word with letters the fold leaves as no Latin letter (a look-alike no table knows: "Gmai\u1C5B", "Gma\u0BA4l"),
// mostly Latin, read with each of those letters as any letter: is it then an email provider ("gmai?" can be gmail)? Chinese,
// Japanese and Korean letters count as letters of their own. Such a word is never read as a mention (server/chatPipeline.js),
// so a letter the fold does not know cannot excuse an address; a name that could not be one ("xX\u0394rkXx", "\u039Blex",
// "Neo\u0416", "\u0414a\u0448a", "\u041E\u043B\u0435\u0433") stays mentionable (focus round 7, FV6-3 and FV6-5: this replaces the mixed-script backstop of round
// 6). An unknown letter is never read as a dot: a letter that prints as one is in the full-stop table (server/lookalikes.js),
// and read as any dot, "\u041E\u043B\u0435\u0433" would be "o.er".
const UNREAD = '\uE000'; // a private-use character: cleanMessage removes them from chat, and one in a name only makes it less mentionable
const UNREAD_LETTER = /(?=\p{L})(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}])\P{ASCII}/gu;
const looseLetters = (source) => source.replace(/(\\.|\[[^\]]*\]|\(\?:|[()|?*+]|\\s)|([a-z])/g, (all, keep, letter) => (letter
  ? `[${(DIGIT_FOR[letter] || letter).replace(/^\[|\]$/g, '')}${UNREAD}]` : all));
const PROVIDER_LOOSE = new RegExp(`^@\\s*(?:${looseLetters(PROVIDER_LONG)}|${looseLetters(PROVIDER_SHORT)})(?![\\p{L}\\p{N}])`, 'u');
export function looselyShapedName(name) {
  const words = foldedOf(String(name ?? '').trim()).split(/\s+/).filter(Boolean);
  return words.some((word) => {
    UNREAD_LETTER.lastIndex = 0;
    if (!UNREAD_LETTER.test(word)) return false;
    const wild = word.replace(UNREAD_LETTER, UNREAD);
    // A word of another script is no Latin word with a letter missing ("שרה" would match any three-letter
    // provider): at least two Latin letters, and more of them than unknown ones.
    const known = (wild.match(/[a-z]/g) || []).length;
    if (known < 2 || wild.split(UNREAD).length - 1 >= known) return false;
    return PROVIDER_LOOSE.test(`@${wild}`) || PROVIDER_LOOSE.test(`@${wild.replace(IN_WORD_JOINER, '')}`);
  });
}
// Words that ask for or give an address, in English and in Chinese, Japanese and Korean ("email", "mail", "write", "contact",
// "text", "dm", "address", "\u90AE\u4EF6", "\u30E1\u30FC\u30EB", "\uBA54\uC77C"). With one anywhere in the line, an internationalised ending in its printed form
// after a name in those scripts is read as an ending, not as the next sentence (focus round 9, FV8V-2). Each alternative is
// a fixed word, read from a word start: linear time. Not "send" (focus round 10, FV9V-4): "@\u5C0F\u660E\u3002\u4E2D\u56FD send me the picture" with a
// \u5C0F\u660E here is a mention and a request for a picture (a concern the signals carry), as production reads it; "send it to sam
// @\u5C0F\u660E\u3002\u4E2D\u56FD" still has the name part.
const ADDRESS_ASK = /(?<![\p{L}\p{N}])(?:e-?mail\w*|mail(?:s|ed|ing|box)?|gmail|hotmail|inbox|write|writes|writing|wrote|contact|reach|message|messages|msg|text|txt|dm|pm|addy|address)(?![\p{L}\p{N}])|\u90AE\u4EF6|\u90AE\u7BB1|\u7535\u90AE|\u90F5\u4EF6|\u90F5\u7BB1|\u96FB\u90F5|\u4FE1\u7BB1|\u30E1\u30FC\u30EB|\uBA54\uC77C/iu;
// The word right before an @ (spaces, and up to two symbols that are no clause mark, between): an email's name part, "sam" in
// "sam @\u5C0F\u660E\u3002\u4E2D\u56FD", "me" in "mail me @...", "\u5C0F\u7EA2" in "\u5C0F\u7EA2 @...". A greeting, a sentence word or a word that ends in a full stop is
// none ("hi @\u5C0F\u660E\u3002\u6211\u7231\u4F60", "thanks @...", "\u8C22\u8C22 @...", "lol. @..."). Focus round 10 (FV9V-3): up to six symbols that are no clause mark,
// spaced or not, may stand between ("sam \u{1F642}\u{1F642}\u{1F642} @..."), and "hit me up" or "hit up" right before the @ asks for an
// address as a name part does ("hit me up @..."; "hmu" and "visit" are name parts already). Not "go to" or "check out": ".\u6211\u7231\u4F60"
// ("I love you") is an ending too, and "go to @\u5C0F\u660E\u3002\u6211\u7231\u4F60" is a mention. Each pattern starts only at a word start, so it
// runs in linear time. Focus round 11 (FV10V-3): any number of such symbols, each with up to one space before it ("sam
// \u{1F642}\u{1F642}\u{1F642}\u{1F642}\u{1F642}\u{1F642}\u{1F642} @..."), read back from the @ one character at a time (symbolsTrimmed): linear time.
const BEFORE_AT_SYMBOL = /^[^\s\p{L}\p{N}\p{M}@\uFF0C\u3002\uFF01\uFF1F\u3001\uFF1B\uFF1A,.!?;:]$/u;
function symbolsTrimmed(words) {
  let end = words.length;
  while (end > 0) {
    const low = words.charCodeAt(end - 1);
    const start = end > 1 && low >= 0xDC00 && low <= 0xDFFF && words.charCodeAt(end - 2) >= 0xD800 && words.charCodeAt(end - 2) <= 0xDBFF ? end - 2 : end - 1;
    if (!BEFORE_AT_SYMBOL.test(words.slice(start, end))) break;
    end = start > 0 && /\s/u.test(words[start - 1]) ? start - 1 : start;
  }
  return words.slice(0, end);
}
const ASK_BEFORE_AT = /(?<![\p{L}\p{N}])hit\s+(?:me\s+)?up$/iu;
const LAST_WORD = /(?<![\p{L}\p{N}\p{M}._%+'\u2019-])[\p{L}\p{N}\p{M}._%+'\u2019-]+$/u;
const NOT_A_NAME_PART = new Set([...SENTENCE_WORDS, ...TAIL_WORDS, ...'hi hey hello hiya heya yo sup thank thanks dear and to for with from'.split(' '),
  ...'\u8C22\u8C22 \u8B1D\u8B1D \u4F60\u597D \u60A8\u597D \u55E8 \u54C8\u54C8 \u3042\u308A\u304C\u3068\u3046 \u3053\u3093\u306B\u3061\u306F \uC548\uB155 \uC548\uB155\uD558\uC138\uC694 \uACE0\uB9C8\uC6CC'.split(' ')]);
const isNamePart = (word) => Boolean(word) && !/[.]$/.test(word) && !NOT_A_NAME_PART.has(word.toLowerCase().replace(/['\u2019]/g, ''));
const namePartBeforeAt = (before) => {
  const words = symbolsTrimmed(before.trimEnd()).trimEnd();
  return isNamePart(LAST_WORD.exec(words)?.[0]) || ASK_BEFORE_AT.test(words);
};
// An @word that ends in a real ending ("@proton.me", "lily @nova.ninja", "@lily.art"): an address, never a mention. An
// internationalised ending in its printed form after a name in Chinese, Japanese or Korean is the next sentence, as it is in a
// display name (realEnding): "@\u5C0F\u660E\u3002\u6211\u7231\u4F60" with a \u5C0F\u660E here is a mention and "I love you" (focus round 8, FV7V-5). Only when nothing
// in the line reads as an address request (focus round 9, FV8V-2): no email's name part right before the @ and no address
// word in the line. Otherwise it is an ending, as a Latin one always is ("email sam @lily.art"): "email sam @\u5C0F\u660E\u3002\u4E2D\u56FD",
// "mail me @\u5C0F\u660E\u3002\u4E2D\u56FD" and "sam @\u5C0F\u660E\u3002\u4E2D\u56FD" are addresses whoever is in the room, as round 7 read them.
const AT_DOTTED_RE = new RegExp(`@${AT_SYMBOL}{0,2}([\\p{L}\\p{N}_][\\p{L}\\p{N}_-]*)(?:\\.[\\p{L}\\p{N}_-]+)*\\.${END}(?![\\p{L}\\p{N}\\p{M}_])`, 'gu');
const asksForAddress = (text, at) => ADDRESS_ASK.test(text) || namePartBeforeAt(text.slice(0, at));
const atDotted = (text) => anyMatch(AT_DOTTED_RE, text, (m, t) => (realEnding(m[2], m[1]) || (realEnding(m[2]) && asksForAddress(t, m.index)))
  && !meNot(m[2], restOf(m, t)));
const DOTTED_NAME = new RegExp(`^([\\p{L}\\p{N}_][\\p{L}\\p{N}_-]*)(?:\\.[\\p{L}\\p{N}_-]+)*\\.${END}\\.?$`, 'u');
// A display name an @ in front of would turn into an address: a word of its folded form is dotted and ends in a real
// ending ("proton.me", "hotmail.co.uk", "Lily.Me", "lily.art", "Lily.Art Kid", "lilyart\u0660com"). Room chat never reads
// such an @name as a mention; "Mr.Bean", "A.J", "Dr.Who" and "D.J. Max" are mentions like any other name (chat focus round
// 4, R3-1; any real ending and the folded reading: focus round 5, FV4-1, FV4-2).
export function addressShapedName(name) {
  return foldedOf(String(name ?? '').trim()).split(/\s+/).some((word) => {
    const m = DOTTED_NAME.exec(word);
    return Boolean(m) && realEnding(m[2], m[1]);
  });
}
// A bare "name.ending" (no @): see the endings above. Read as the one pattern
//   (?<![\p{L}\p{N}\p{M}_-])(?<![\p{L}\p{N}]\.)(?=[\p{N}-]*\p{L})(NAME+)((?:\.NAME+)*)\.END(?![\p{L}\p{N}\p{M}_-])
// would read, match after match, but in linear time (focus round 7, FV6-1): that pattern re-read a chain such as
// "a-.a-.a-." from every label after a "-.", although a later start in a chain can only fail where an earlier one did.
// BARE_CHAIN takes the whole chain of labels from a start the pattern allows; the match is the chain up to its last label
// that END reads whole and that "_" does not follow (a "." follows every label but the last), with the first label as the
// name and the labels between as `more`. A chain without such a label matches nothing, and reading goes on after it.
const BARE_CHAIN = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_-])(?<![\\p{L}\\p{N}]\\.)(?=[\\p{N}-]*\\p{L})${NAME}+(?:\\.${NAME}+)*`, 'gu');
const END_LABEL = new RegExp(`^${END}$`, 'u');
function* bareDomains(text) {
  BARE_CHAIN.lastIndex = 0;
  for (let chain = BARE_CHAIN.exec(text); chain; chain = BARE_CHAIN.exec(text)) {
    const labels = chain[0].split('.');
    const underscoreAfter = text[chain.index + chain[0].length] === '_';
    let k = labels.length - 1;
    while (k >= 1 && !(END_LABEL.test(labels[k]) && (k < labels.length - 1 || !underscoreAfter))) k -= 1;
    if (k < 1) continue;
    const whole = labels.slice(0, k + 1).join('.');
    const m = [whole, labels[0], labels.slice(1, k).map((label) => `.${label}`).join(''), labels[k]];
    m.index = chain.index;
    yield m;
    BARE_CHAIN.lastIndex = chain.index + whole.length;
  }
}
function bareDomain(m, text) {
  const [, name, more, e] = m;
  if (!realEnding(e, name)) return false;
  const labels = more ? more.slice(1).split('.') : [];
  const lower = e.toLowerCase();
  if (labels.some((label) => FREE_HOSTS.has(label.toLowerCase()))) return true;
  if (SECOND_LEVEL.has((labels.at(-1) ?? name).toLowerCase()) && lower.length === 2) return true;
  if (ALWAYS.has(lower)) return true;
  if (WORDY.has(lower) || [...name].length < 2) return false;
  return !sentenceGoesOn(restOf(m, text));
}
// A site word before a name with any real ending ("go to lilyart.me", "my site is lily.ninja", "check out lilyart.art"),
// or "is my site" after it ("lilyart.art is my site"). An everyday-word ending followed by another word of the sentence
// is a typo ("go to school.it was fun").
const SITE_CUE = new RegExp(`\\b(?:site|website|web\\s?site|page|blog|link|url|portfolio|shop|store|go\\s+to|goto|visit|check\\s+out|look\\s+up|search|google|type\\s+in|find\\s+(?:me|us)\\s+(?:at|on))\\b[^.!?\\n]{0,30}?(?<![\\p{L}\\p{N}\\p{M}])(${NAME}{2,})((?:\\.${NAME}+)*)\\.${END}(?![\\p{L}\\p{N}\\p{M}_-])`, 'giu');
// An everyday-word ending after "the", "a" or "this" is a thing in a sentence, not a site ("go to the art.page lol").
const ARTICLE_BEFORE = /(?:^|\s)(?:the|a|an|this|that|these|those)\s+$/i;
const siteCue = (m, text) => {
  const e = m[3].toLowerCase();
  if (!realEnding(e, m[1]) || meNot(e, restOf(m, text))) return false;
  if (!WORDY.has(e)) return true;
  return !sentenceGoesOn(restOf(m, text)) && !ARTICLE_BEFORE.test(text.slice(0, m.index + m[0].length - m[1].length - (m[2] || '').length - e.length - 1));
};
const SITE_AFTER = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}._-])(${NAME}{2,})((?:\\.${NAME}+)*)\\.${END}\\s+(?:is|=|'?s)\\s+(?:my|our|the|his|her)\\s+(?:new\\s+)?(?:site|website|web\\s?site|page|blog|link|portfolio|shop|store|url)\\b`, 'giu');
// A name, "at" (or "(at)", "(a)", "a t", "at sign", "at-sign", "atsign", "at symbol", "@ sign", "@ symbol") and a domain
// with any real ending: "write to sam at lilyart.club", "kid (at) pm.me".
const SPELLED_AT = new RegExp(`(?<![\\p{L}\\p{N}._%+'-])([\\p{L}\\p{N}._%+'-]+)${AT_SYMBOL}{0,2}(\\s+a\\s?t(?:[\\s-]*(?:sign|symbol))?\\s+|\\s+${AT_WRAP}at${AT_WRAP}\\s+|\\s*[([{<]\\s*a(?:t)?\\s*[)\\]}>]\\s*|\\s*@${AT_SYMBOL}{0,2}\\s*(?:sign|symbol)\\s+)${AT_SYMBOL}{0,2}(${NAME}+)((?:${DOMAIN_SYMBOL}{0,3}\\.${NAME}+)*${DOMAIN_SYMBOL}{0,3}\\.${END})(?![\\p{L}\\p{N}\\p{M}])`, 'giu');
// A Chinese, Japanese or Korean ending after a name in those scripts is no ending (realEnding), unless the line has an address
// word or the word before the "at" is an email's name part, as after an @ (atDotted): "email me at \u5C0F\u660E\u3002\u4E2D\u56FD", "sam at
// \u5C0F\u660E\u3002\u4E2D\u56FD", "write to sam at \u5C0F\u660E dot \u4E2D\u56FD" are addresses, "look at \u5C0F\u660E\u3002\u6211\u7231\u4F60" is not (focus round 9, FV8V-2). The same in the spaced
// email below ("email sam @ \u5C0F\u660E\u3002\u4E2D\u56FD").
const endingHere = (e, name, text, local) => realEnding(e, name) || (realEnding(e) && (ADDRESS_ASK.test(text) || isNamePart(local)));
const spelledAtWith = (dot) => (m, text) => {
  const [, local, at, first, tail] = m;
  const plainAt = /^\s+at\s+$/i.test(at);
  return endingsOf(tail, restOf(m, text)).some(({ e, more, rest, dots }) => endingHere(e, first, text, local)
    && !(plainAt && sentenceAfterAt(local, first, e, rest, more, dots ? 'loose' : dot)));
};
const spelledAt = spelledAtWith('');
// A name spelled with " dot " and an ending: "lilyart dot com", "sam at lilyart d o t co d o t uk" (the folded reading
// reads "d o t", "d-o-t", "period" as "dot" and "c o m" after it as "com"). Any real ending that is no everyday word, and
// the short list it always had, also with a digit for a letter ("lilyart dot c0m": chat focus round 6, FV5-6). Focus round 8
// (FV7V-2): "dawt", "doht" and "full stop" for "dot", "point" before a "com" that ends the line or a request ("good point com
// on" is "come on"), a "dot" glued to the name before com, net or org ("lilyartdotcom": no word ends so), and "kom" for
// "com" ("lilyart dot kom").
const DOT_WORD_ENDINGS = new Set([...SPELLED_ENDINGS, 'ninja', 'email']);
// The label is captured, and so is a round-8 dot word (dawt, doht, full stop, point): before one of those an article, a
// determiner, a place or time word, a sentence word, a greeting or "at" is no site's name ("the full stop com on", "at the end
// dawt com", "hi point com", "look at dawt com on": focus round 9, FV8V-3), while "lilyart dawt com" still counts. A "dot" glued
// between "-" or "_" before com, net or org is a dot as the glued "dotcom" is ("lilyart-dot-com", "lilyart_dot_com": FV8V-1); so
// are a glued "dawt" and a glued "dot" before "kom" ("lilyartdawtcom", "lilyartdotkom": FV8V-4), and "full-stop" is "full stop".
// Focus round 10 (FV9V-2): the glued "dot" may sit between one to three of the symbols that may wrap "at" (AT_WRAP:
// "lilyart~dot~com", "lilyart*dot*com", "lilyart--dot--com"), and that wrapped form is captured too, so an article, a
// determiner, a place or sentence word or a greeting before it is no site's name ("the-dot-com bubble", "my dad worked at
// the-dot-com", which round 9 counted). Focus round 12: "period" glued so too ("lilyartperiodcom", "lilyart periodcom"), and
// "dot", "d0t" or "period" glued to the name with a space before com, net or org ("lilyartdot com", "lilyartperiod com").
const SPELLED_DOT_RE = new RegExp(`(?<![a-z0-9-])([a-z0-9-]{2,})${AT_SYMBOL}{0,3}\\s*(?:[([{<]\\s*dot\\s*[)\\]}>]|\\sdot\\s|\\sd0t\\s|\\s(?:punto|punkt|ponto)\\s|\\s(dawt|doht|full[\\s-]?stop)\\s|\\s(point)\\s(?=com${ENDS_THERE})|\\s(?:dot|d0t|period)(?=com|net|org)|(?:d[o0]t|dawt|period)(?=(?:com|net|org|kom)(?![a-z0-9]))|(?<=[a-z0-9])(?:d[o0]t|period)\\s(?=(?:com|net|org)(?![a-z0-9]))|(${AT_WRAP}{1,3}(?:d[o0]t|dawt)${AT_WRAP}{1,3})(?=(?:com|net|org|kom)(?![a-z0-9])))\\s*((?=[a-z0-9]*[a-z])[a-z0-9]{2,})(?![a-z0-9])`, 'giu');
const LETTER_FOR_DIGIT = { 0: 'o', 1: 'l', 3: 'e', 4: 'a', 5: 's', 7: 't', 9: 'g' };
// Focus round 11 (FV10V-4, low): a plain " dot " after such a word ("the dot com bubble", "at the dot com party") is still a dot
// to the strict reading, as before, so the line is refused; the lenient reading (contactRefusal) reads it as no site's name, so
// such a line counts toward neither the cool-off nor the signals report.
const spelledDot = (m, text) => {
  if (NOT_A_BARE_LABEL.has(m[1].toLowerCase())) {
    if (m[2] || m[3] || m[4] || comeRead?.lenient) return false;
    if (comeRead) comeRead.held = true;
  }
  const e = m[5].toLowerCase().replace(/^kom$/, 'com');
  if (meNot(e, restOf(m, text))) return false; // "see you at lunch dot me too" (focus round 7, FV6-5)
  const letters = /^[a-z]*/.exec(e)[0];
  if (letters.length >= 2 && (DOT_WORD_ENDINGS.has(letters) || (TLDS.has(letters) && !WORDY.has(letters)))) return true;
  return /\d/.test(e) && DOT_WORD_ENDINGS.has(e.replace(/\d/g, (d) => LETTER_FOR_DIGIT[d] || d));
};
// A dot spelled out between two labels, read as the "." it stands for: " dot ", "(dot)", "[dot]", "d0t", and on the folded
// reading "d o t", "d-o-t", "period" and "[d]" (server/lookalikes.js reads those as " dot "). Only the address rules that
// need "at", an @ or a site word around the domain read this reading ("write to sam at lilyart dot club", "lily.parker @
// samdraws dot club", "go to lilyart dot club"), so any real ending counts there, everyday words included, with the same
// sentence readings as the dotted form ("meet at school dot it was fun"); a bare "lilyart dot club" stays with SPELLED_DOT
// (focus round 7, FV6-2). Not a label before such a dot: an article or a determiner ("look at the dot art", "check out my
// dot art") or "polka" ("we are at a polka dot party"); and "dot" is no ending ("lily dot dot dot") unless the line ends
// right after it, or a symbol or a word that only ends a request follows ("sam at lilyart dot dot", "sam at lilyart dot dot
// pls": .dot is a real ending; focus round 8, FV7V-6).
// Focus round 8 (FV7V-2): "dawt", "dott", "doht" and "full stop" are dots here too ("sam at lilyart dawt com", "email sam at
// lilyart full stop com"); a "dot" glued inside a label before a real ending is one ("sam at lilyartdotcom", "visit
// lilyartdotclub"), a two-letter ending only from the short spelled list (SPELLED_ENDINGS): in the system dictionaries the words
// that hold a glued "dot" end in a two-letter one ("anecdotes", "antidotes", "anecdotal", "herodotus", Italian "prodotto",
// French "radoter"), and only "endothermes" in a longer one; and "kom" after a spelled dot is "com" ("sam at lilyart dot kom").
const NOT_A_LABEL = new Set('a an the this that these those my your ur yur his her its our their some any no every each one polka'.split(' '));
const NOT_A_BARE_LABEL = new Set([...NOT_A_LABEL, ...PLACE_WORDS, ...SENTENCE_WORDS, ...'at to on in of for with from by hi hey hello hiya yo'.split(' ')]);
const DOT_WORD = '(?:d[o0]t|dawt|dott|doht|full[\\s-]?stop|punto|punkt|ponto|point)';
// Focus round 9 (FV8V-1): the dot word may be wrapped in one or two symbols on either side, with or without spaces, as "at" may
// be ("sam at lilyart -dot- com", "*dot*", "'dot'", "/dot/", "sam at lilyart - dot - com", "write to sam at lilyart _dot_ club"),
// and glued between two labels so ("sam at lilyart-dot-club", "lilyart_dot_com"); the brackets ("(dot)") are one such wrap.
// Each side is spaces, or spaces and symbols and spaces, two classes that never overlap, and a label starts only where none
// ends: linear time. Focus round 10 (FV9V-2): up to three symbols on a side ("sam at lilyart ~~~dot~~~ com", "---dot---").
const DOT_WRAP = '[^\\s\\p{L}\\p{N}\\p{M}]{1,3}';
const DOT_SPELLED = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}-])([\\p{L}\\p{N}\\p{M}-]+)(?:\\s*${DOT_WRAP}\\s*|\\s+)${DOT_WORD}(?:\\s*${DOT_WRAP}\\s*|\\s+)(?=[\\p{L}\\p{N}])(?!d[o0]t(?![\\p{L}\\p{N}])(?!${ENDS_THERE_BODY}))`, 'giu');
const DOT_HINT = /d[o0]t|dawt|doht|full[\s-]?stop|punto|punkt|ponto|point|period|d[\s._*-]{1,3}o[\s._*-]{1,3}t/i;
// A "dot" (or "dawt": focus round 9, FV8V-4) glued between a label of at least two letters or digits and an ending (read first,
// so only the "dot" right before a word's last letters is tried, and the look-behind is two characters: linear time).
const GLUED_DOT = /(?=(?:d[o0]t|dawt|period)(\p{L}{2,24})(?![\p{L}\p{N}\p{M}]))(?<=[\p{L}\p{N}]{2})(?:d[o0]t|dawt|period)/giu;
// An internationalised ending in its printed form counts glued too ("lilyartdot\u0440\u0444": no dictionary word ends so; focus round 12).
const gluedEnding = (e) => realEnding(e) && ([...e].length > 2 || SPELLED_ENDINGS.has(e.toLowerCase()) || IDN_TLDS.has(e.toLowerCase()));
const SPELLED_KOM = /(?<=[\p{L}\p{N}]\.)kom(?![\p{L}\p{N}])/giu;
// "my" before a spelled dot and "com" is a label (focus round 11, FV10V-1): my.com is a mail provider's ("sam at my *dot* com
// email me"); "check out my dot art" is not.
const MY_COM = /^com(?![\p{L}\p{N}])/iu;
// Focus round 12 (FV11V-1, FV11V-5): after an email's name part and "at" (or an @), such a word before any spelled dot ("dot",
// "-dot-", "_dot_", "*dot*", "~dot~", "d0t", "(dot)", and "period", which the folded reading keeps after "my") and com, net, org,
// edu, gov, info or biz, a real ending that is no everyday word ("\u0440\u0444", "uk") or, in a line with an address word, any real
// ending (namedEnding), is the domain's label: "sam at my-dot-net email me", "email sam at my -dot-org", "sam at your-dot-com
// email me", "sam at my period com email me", "sam at my dot art email me". Bare, it stays no label ("the-dot-com bubble", "my dad
// worked at the-dot-com"), and so it does before an everyday-word ending with no address word ("meet me at the dot it was fun",
// "lily at the dot party lol"). A match starts only at a word start, and each part is one class or a fixed word: linear time.
const NAMED_END = '([\\p{L}\\p{N}](?:[\\p{L}\\p{N}\\p{M}-]*[\\p{L}\\p{N}\\p{M}])?)(?![\\p{L}\\p{N}\\p{M}-])';
const NAMED_STRONG = new Set(['com', 'net', 'org', 'edu', 'gov', 'info', 'biz']);
// Any real ending in a line with an address word (ADDRESS_ASK: "sam at my dot art email me", "sam at lilyart \u{1F534} club email me").
const namedEnding = (e, text) => NAMED_STRONG.has(e.toLowerCase()) || (realEnding(e) && (!WORDY.has(e.toLowerCase()) || ADDRESS_ASK.test(text)));
const NAMED_LABEL_DOT = new RegExp(`(?<![\\p{L}\\p{N}._%+'-])([\\p{L}\\p{N}._%+'-]+)(\\s+${AT_WRAP}?a\\s?t${AT_WRAP}?\\s+|\\s*@${AT_SYMBOL}{0,2}\\s*|\\s*[([{<]\\s*at?\\s*[)\\]}>]\\s*)`
  + `(${[...NOT_A_LABEL].sort((a, b) => b.length - a.length).join('|')})(?:\\s*${DOT_WRAP}\\s*|\\s+)(?:${DOT_WORD}|period)(?:\\s*${DOT_WRAP}\\s*|\\s+)`
  + `(?=${NAMED_END})`, 'giu');
const namedLabels = (text) => text.replace(NAMED_LABEL_DOT, (all, local, at, label, e) => (isNamePart(local) && namedEnding(e, text) ? `${local}${at}${label}.` : all));
// Focus round 12: "d o t", "d-o-t" and "period" read as " dot " here too, as the folded reading reads them (server/lookalikes.js,
// with the same school periods left alone: "my 3rd period com sci class"), so an internationalised ending, which the fold reads
// as other letters, is read after them ("sam at lilyart period \u0440\u0444"); and a "dot", "dawt" or "period" glued to the name
// with a space before a strong or non-everyday ending is a dot ("sam at lilyartdot \u0440\u0444", "sam at lilyartperiod com"; not
// "sam at polkadot party"). Fixed words and a two-character look-behind: linear time.
const SPELLED_DOT_WORDS = /(?<![\p{L}\p{N}])(?:d[\s._*-]{1,3}o[\s._*-]{1,3}t|(?<!(?:\d(?:st|nd|rd|th)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|last|next|this|that|my|your|ur|the|a|each|every|free|lunch|class|study)\s)period)(?![\p{L}\p{N}])/giu;
const GLUED_LEFT_DOT = new RegExp(`(?<=[\\p{L}\\p{N}]{2})(?:d[o0]t|dawt|period)\\s+(?=${NAMED_END})`, 'giu');
const dotsSpelled = (text) => namedLabels(text).replace(SPELLED_DOT_WORDS, 'dot').replace(GLUED_LEFT_DOT, (dot, e) => (namedEnding(e, text) ? '.' : dot)).replace(DOT_SPELLED, (all, label, at, whole) => (NOT_A_LABEL.has(label.toLowerCase())
  && !(label.toLowerCase() === 'my' && MY_COM.test(whole.slice(at + all.length))) ? all : `${label}.`))
  .replace(GLUED_DOT, (dot, e) => (gluedEnding(e) ? '.' : dot))
  .replace(SPELLED_KOM, 'com');
const URL_START = /(?:https?:\/\/|www\.)/i;
// These rules and the bare-domain, spaced-email and spaced-domain shapes below match only where the text holds a "." (each pattern
// has a literal one before the ending), so a text without one is not scanned: the same verdicts, in less time on a long line
// (focus round 8, FV7V-4).
const SITE_RULE = rule((text) => text.includes('.') && (anyMatch(SITE_CUE, text, siteCue) || anyMatch(SITE_AFTER, text, (m) => realEnding(m[3], m[1]))));
const SPELLED_AT_RULE = rule((text) => text.includes('.') && anyMatch(SPELLED_AT, text, spelledAt));
// The same on a reading whose dots were spelled out or symbols (contactDetail's `dotted`), with "com" also read as "come", and
// on the reading whose round marks are dots (`round` in contactDetail: "come" only in the lenient reading, focus round 11).
const SPELLED_AT_SPELLED_RULE = rule((text) => text.includes('.') && anyMatch(SPELLED_AT, text, spelledAtWith('spelled')));
const SPELLED_AT_ROUND_RULE = rule((text) => text.includes('.') && anyMatch(SPELLED_AT, text, spelledAtWith('loose')));
// A digit typed for a letter in a dotted ending that then spells one of the strong endings ("lilyart.c0m", "sam@kidmail.n3t",
// "lily.0rg"): read as that ending, as the spelled form already is ("lilyart dot c0m": focus round 7, FV6-3).
const ENDING_WITH_DIGIT = /(?<=[\p{L}\p{N}]\.)(?:c[o0]m|n[e3][t7]|[o0]r[g9]|[e3]du|g[o0]v|[i1]nf[o0]|b[i1][z2])(?![\p{L}\p{N}])/giu;
const endingDigits = (text) => text.replace(ENDING_WITH_DIGIT, (e) => (/\d/.test(e) ? e.toLowerCase().replace(/[0-9]/g, (d) => ({ 0: 'o', 1: 'i', 3: 'e', 7: 't', 9: 'g', 2: 'z' }[d])) : e));
// Marks that are no full stop but can stand for one when glued between a name and a strong ending (focus round 7, FV6-4):
// emoji circles and squares, small squares, the degree sign, the Kangxi dot and its radical, and the spacing ticks
// ("visit lilyart\u{1F534}com", "lilyart\u00B0net"); and a comma, a semicolon or an ideographic comma, only before a "com"
// that ends the line ("visit lilyart,com": "hair,net", "more,info" and "ok,com on" are typos). The other dot look-alikes
// are full stops already (server/lookalikes.js).
// Focus round 8 (FV7V-2) adds the large and medium squares and the small diamonds and the record button ("lilyart\u2B1Bcom"), and
// focus round 9 (FV8V-4) the stop button, the fisheye, the large circle and the circled bullet ("sam at lilyart \u25C9 com"), and
// focus round 12 (FV11V-2) the card suit diamonds, the medium and small diamonds and lozenges ("sam at me \u2666 com email me").
const OTHER_DOT_MARKS = '\\u00B0\\u02CC\\u02F3\\u25A0\\u25A1\\u25AA\\u25AB\\u25C6-\\u25C9\\u2662\\u2666\\u2B25-\\u2B2B\\u25EF\\u25FB-\\u25FE\\u23F9\\u23FA\\u29BF\\u2B1B\\u2B1C\\u2F02\\u4E36\\u{1F534}-\\u{1F539}\\u{1F518}\\u{1F7E0}-\\u{1F7EB}';
const STRONG_ENDING = '(?:com|net|org|edu|gov|info|biz)(?![\\p{L}\\p{N}])';
const OTHER_DOT = new RegExp(`(?<=[\\p{L}\\p{N}])(?:[${OTHER_DOT_MARKS}](?=${STRONG_ENDING})|[,;\\u3001](?=com[^\\p{L}\\p{N}]*$))`, 'giu');
const otherDots = (text) => text.replace(OTHER_DOT, '.');
// The same marks (not the comma, semicolon or ideographic comma) glued between two labels before any ending: read only by
// the rules that need "at", an @ or a site word around a domain, as a spelled dot is ("go to samdraws\u{1F534}me", "visit
// samdraws\u25AAart": focus round 7, found by the round-6 tester's soak). With a space on either side or both, only before a
// strong ending that ends the line or that a symbol or a word that only ends a request follows ("sam at lilyart \u{1F534} com",
// "sam at lilyart \u25AA com", "lilyart \u{1F534}com pls": focus round 8, FV7V-2): a colour emoji between two words is everyday chat
// ("my team is at red \u{1F534} blue \u{1F535}"), and so is "com on" for "come on" ("see you at lunch \u{1F535} com on").
const OTHER_DOT_ANY = new RegExp(`(?<=[\\p{L}\\p{N}])[${OTHER_DOT_MARKS}](?=[\\p{L}\\p{N}])`, 'gu');
const OTHER_DOT_SPACED = new RegExp(`(?<=[\\p{L}\\p{N}]) ?[${OTHER_DOT_MARKS}] ?(?=(?:com|net|org|edu|gov|info|biz)${ENDS_THERE})`, 'giu');
// After "me" or "my" the same marks with a space beside them are a dot before any "com" (focus round 11, FV10V-1): me.com and
// my.com are mail providers', so "sam at me \u{1F534} com email me" is an address, whatever follows ("look at me \u{1F534} com
// on" could be either: sentenceAfterAt refuses it without counting). The look-behind reads two letters: linear time. Focus round 12
// (FV11V-2): there, stars, sparkles and hearts are such dots too ("sam at me \u2B50 com email me", "kid22 at my \u2726 com"); between
// other words they stay emoji (a recorded limit).
const MAIL_DOT_MARKS = `${OTHER_DOT_MARKS}\\u2605\\u2606\\u2726-\\u2730\\u2B50\\u{1F31F}\\u2661\\u2665\\u2764\\u{1F493}-\\u{1F49F}\\u{1F5A4}\\u{1F90D}\\u{1F90E}\\u{1F9E1}`;
const MAIL_DOT_SPACED = new RegExp(`(?<=(?<![\\p{L}\\p{N}\\p{M}])m[ey]) ?[${MAIL_DOT_MARKS}] ?(?=com(?![\\p{L}\\p{N}]))`, 'giu');
// Focus round 12 (FV11V-7): after an email's name part, "at" (or an @) and a label, the same marks with a space beside them are a
// dot before com, net, org, edu, gov, info or biz, or a real ending that is no everyday word (NAMED_END above), whatever follows:
// "sam at lilyart \u{1F534} com email me", "sam at kidmail \u{1F7E5} com text me", "sam at lilyart \u25EF com email me", "sam at
// lilyart \u{1F534} \u0440\u0444" (sentenceAfterAt reads "come" there only after an object pronoun: "see you at lunch \u{1F535} com
// on"). With no name part before "at" the marks stay emoji ("my team is at red \u{1F534} com on"), and before an everyday-word
// ending too ("sam at red \u{1F534} team"). A line with none of the marks is not read again; a match starts only at a word start,
// and each part is one class: linear time.
const NAMED_OTHER_DOT = new RegExp(`(?<![\\p{L}\\p{N}._%+'-])([\\p{L}\\p{N}._%+'-]+)(\\s+${AT_WRAP}?a\\s?t${AT_WRAP}?\\s+|\\s*@${AT_SYMBOL}{0,2}\\s*|\\s*[([{<]\\s*at?\\s*[)\\]}>]\\s*)`
  + `([\\p{L}\\p{N}\\p{M}-]+) ?[${OTHER_DOT_MARKS}] ?(?=${NAMED_END})`, 'giu');
const OTHER_DOT_HINT = new RegExp(`[${OTHER_DOT_MARKS}]`, 'u');
const namedOtherDots = (text) => (OTHER_DOT_HINT.test(text)
  ? text.replace(NAMED_OTHER_DOT, (all, local, at, label, e) => (isNamePart(local) && namedEnding(e, text) ? `${local}${at}${label}.` : all)) : text);
// A round full-stop look-alike with a space beside it (focus round 10, FV9V-1): a circle, a bullet, a middle dot or any other
// full-stop look-alike (server/lookalikes.js) that is no script's full stop (\p{Terminal_Punctuation} keeps ".", "\u3002",
// "\u06D4", "\u1362" and the like), with a space on either side: "look at this \u26AA com on", "look at the moon \u26AA com see",
// "look at that \u2022 com on". The skeleton reads it as a full stop, so the readings with their spaces out read "this.com" and
// "moon.com" there and refused those lines. contactDetail keeps such a mark out of the skeleton and folded readings it takes
// the spaces out of (as ROUND_KEPT, a control character: cleanMessage turns those into spaces in every text the gate reads, so
// nobody can type one, and a one-byte character keeps those readings on the engine's fast one-byte strings) and reads it as a
// dot the way a spelled or emoji dot is read: by the rules that need "at", an @ or a site word around a domain, with "com" also
// read as "come" ("sam at lilyart \u26AA com", "go to lilyart \u2022 club" and "sam @ lilyart \u25CF art" are addresses; "look at
// this \u26AB com" is not), and after a bare name only before a strong ending that ends there, as an emoji dot
// (OTHER_DOT_SPACED; the label is no article, place word, sentence word or greeting: "lilyart \u26AA com" is a site, "look at
// the moon \u26AA com see" is not). Each pattern reads a mark only at itself or at a label's start: linear time.
// ROUND_CLASS holds those marks as one character class with no look-around, read once from DOT_CLASS's escapes and ranges (each
// code point kept only when DOT_CLASS matches it and it is no Terminal_Punctuation; about 2 ms at load), so a line with none of
// them, nearly every line, costs one quick scan (ROUND_ANY).
const DOT_ONE = new RegExp(`^[${DOT_CLASS}]$`, 'u');
function roundClass() {
  const marks = [];
  let from = null;
  let dash = false;
  for (const [, wide, narrow, isDash] of DOT_CLASS.matchAll(/\\u\{([0-9A-Fa-f]+)\}|\\u([0-9A-Fa-f]{4})|(-)/g)) {
    if (isDash) { dash = true; continue; }
    const to = parseInt(wide || narrow, 16);
    for (let code = dash ? from + 1 : to; code <= to; code += 1) {
      const ch = String.fromCodePoint(code);
      if (DOT_ONE.test(ch) && !/\p{Terminal_Punctuation}/u.test(ch)) marks.push(`\\u{${code.toString(16)}}`);
    }
    from = to;
    dash = false;
  }
  return marks.join('');
}
const ROUND_CLASS = roundClass();
const ROUND_ANY = new RegExp(`[${ROUND_CLASS}]`, 'u');
const LOOSE_ROUND = new RegExp(`(?<=\\s)[${ROUND_CLASS}]|[${ROUND_CLASS}](?=\\s)`, 'gu');
const ROUND_KEPT = '\u0001';
const ROUND_GLUED = new RegExp(` ?${ROUND_KEPT} ?`, 'gu');
const ROUND_BARE = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_-])([\\p{L}\\p{N}\\p{M}-]+) ?${ROUND_KEPT} ?(?:com|net|org|edu|gov|info|biz|ly|io|(?:co|com|org|net|ac|gov|edu|ne|or|gob)\\.[a-z]{2})${ENDS_THERE}`, 'giu');
const roundBare = (text) => anyMatch(ROUND_BARE, text, (m) => !NOT_A_BARE_LABEL.has(m[1].toLowerCase()));
// A negative circled or squared A standing alone between words prints as an at sign ("write to sam \u{1F150} gmail"); a
// circled A is cleaned into a plain "A", which reads as a letter (focus round 7, FV6-4).
const AT_LETTER = /(?<=\s)[\u{1F150}\u{1F170}](?=\s)/gu;
const atLetters = (text) => text.replace(AT_LETTER, 'at');
const DISCORD_GG = /\b(?:discord|disc|dc)\s*(?:\.|dot\s*)?\s*gg\s*(?:\/|slash)\s*\w/i;
const HARD = [
  // An email or an @name, also with a symbol or two after the @ ("@^lily"); not "@4", "@4:30", "@home", "@noon" or "@everyone".
  ['at', new RegExp(`@${AT_SYMBOL}{0,2}(?!(?:\\d{1,2}(?::\\d{2})?\\s?(?:[ap]\\.?m\\.?)?|home|school|work|lunch|dinner|recess|break|noon|night|midnight|tonight|everyone|everybody|all|you|u|him|her|them|me|ur|my|mine|the|grandmas?|nans?)(?![\\p{L}\\p{N}_]))[\\p{L}\\p{N}_]`, 'u')],
  ['url', URL_START],
  ['domain', rule((text) => { if (!text.includes('.')) return false; for (const m of bareDomains(text)) if (bareDomain(m, text)) return true; return false; })],
  ['domain', SITE_RULE],
  ['spelled', SPELLED_AT_RULE],
  ['domain', DISCORD_GG],
  ['path', /(?<![\p{L}\p{N}-])[\p{L}\p{N}-]+\.[a-z]{2,}\/[^\s]/iu],
  ['spelled', rule((text) => anyMatch(SPELLED_DOT_RE, text, spelledDot))],
  // An email provider named after "at" or "@": "bobdraws22 at g mail", "bob.draws22 (at) gmail".
  ['spelled', PROVIDER],
  // A phone number shape: seven or more digits (any script, circled and dingbat digits too), typed as digits or
  // as English or Spanish number words, with up to four characters that are neither letters nor digits between
  // them ("555|123|4567", "555 - 123 - 4567"). A thousands comma ("1,000,000") is not a separator. Tested after
  // numberTokens() below has taken out dates, times, sums and scores, and also with letters read as digits between digit
  // groups (letterDigits below: "555 l23 4567", "555 one23 4567").
  ['digits', /(?:(?:\p{N}|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine|cero|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve)\b)(?:(?!,\p{N}{3}(?!\p{N}))[^\p{L}\p{N}]){0,4}){7,}/iu],
  // A number, one to three name words and a street word; not a count ("3 cars on the road"), a trip ("a 3 hour drive"),
  // a game track or a sweet ("mario kart 8 rainbow road", "2 rocky road bars", "3 sesame street characters").
  ['street', /\b\d{1,5}\s+(?!(?:rainbow|rocky|sesame|yellow brick|abbey) (?:road|street)\b)(?:(?!(?:on|by|in|at|the|a|an|my|your|ur|our|his|her|their|near|down|up|across|along|to|from|of|and|with|for|into|onto|over|under|behind|this|that|hours?|hrs?|minutes?|mins?|miles?|kms?|days?|seconds?|secs?|weeks?|cars?|houses?|trees?|lanes?|people|kids|dogs?|cats?)\b)[a-z]+\s+){1,3}(?:street|road|avenue|lane|drive|boulevard|blvd|rd|ave)\b/i],
];
// An email or a link with spaces around its @ and dots: "bob @ gmail . com", "bit . ly / abc". The part after the
// last dot must be a real ending, so "see u @ 4. ok?" and "lol @ him. hes so funny" are two sentences. The name part
// may end in any symbol an email's name part may hold ("sam+ @ proton.me", "sam%@ live.co.uk"), and up to two other
// symbols may stand on either side of the @ ("sam@^yahoo.fr", "mia)@live .de"), with a space after those after it ("sam ~@~
// lilyart.art": focus round 6, FV5-6). Any real ending (focus round 5), except
// an everyday-word ending that starts the next sentence ("lol @ him. so funny", "im @ home.so bored").
const SPACED_EMAIL_RE = new RegExp(`(?<![\\p{L}\\p{N}._%+'!#$&*/=?^\`{|}~-])([\\p{L}\\p{N}._%+'!#$&*/=?^\`{|}~-]+)(?:\\s?${AT_SYMBOL}){0,2}@(?:${AT_SYMBOL}{1,2}\\s?)?(?=[\\p{N}-]*\\p{L})(${NAME}+)((?:${DOMAIN_SYMBOL}{0,3}\\.${NAME}+)*${DOMAIN_SYMBOL}{0,3}\\.${END})(?![\\p{L}\\p{N}\\p{M}])`, 'giu');
const spacedEmail = rule((text) => text.includes('@') && text.includes('.') && anyMatch(SPACED_EMAIL_RE, text, (m, t) => endingsOf(m[3], restOf(m, t))
  .some(({ e, more, rest, dots }) => endingHere(e, m[2], t, m[1]) && !sentenceAfterAt(m[1], m[2], e, rest, more, dots ? 'loose' : ''))));
const SPACED_DOMAIN = new RegExp(`(?<![\\p{L}\\p{N}-])[\\p{L}\\p{N}-]+\\.(?:com|net|org|ly|io|(?:co|com|org|net|ac|gov|edu|ne|or|gob)\\.[a-z]{2})(?![\\p{L}\\p{N}])`, 'iu');
// Each space run is read from its first space (a look-behind), so a long run of spaces is not re-read from each of them:
// the same replacements in linear time (focus round 7, FV6-1).
const despace = (text) => text.replace(/(?:(?<!\s)\s+)?@\s*/g, '@').replace(/(?<!\s)\s+\.\s*|\.\s+/g, '.');
// A space before a dot ("leo.k at mac .fr", "kid (at) lily . art"): a full stop that ends a sentence has its space
// after it ("see you at 5. me too"), so this reading joins only the others, for the "at" spelling.
// A full stop with a space after it joins too when the word after it is an ending that is no everyday word ("x at live.
// io"), which no sentence starts with.
const despaceBefore = (text) => text.replace(/(?<!\s)\s+\.\s*/g, '.')
  .replace(/\.\s+([\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?)(?![\p{L}\p{N}])/gu, (all, word) => (realEnding(word) && !WORDY.has(word.toLowerCase()) ? `.${word}` : all));
// Letters typed for digits between digit groups, for the phone shape: in a group with a digit in it, l and I are 1 and o
// and O are 0 ("555 l23 4567", "555-I23-4567"), and so is a "|" inside such a group when one of those letters is in it
// ("980 8|O 7380"); a "|" at the edge of a digit group is 1 ("555 |23 4567", "51l.1I|.9O|2"; between two groups,
// "555|123", it stays a separator); a group of three or four of those letters alone between a group of three or more
// digits and one of four or more is digits too ("555 OOO 1234", "555 lll 4567", "88| lol 3654": chat focus round 6,
// FV5-6; "we got 10 lol 20" is no phone number), except a laugh, "lol" or "lool", between two groups of plain digits in a
// line with no phone word ("i got 100 lol 2000 is the max": focus round 7, FV6-5; "call me 739 lol 5935" and "82o-lol-1IOO"
// stay phone numbers); and a number word glued to digits is its digit ("555 one23 4567").
const DIGIT_WORDS = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
const GLUED_NUMBER_WORD = /(?<=\p{N})(?:zero|one|two|three|four|five|six|seven|eight|nine)(?!\p{L})|(?<!\p{L})(?:zero|one|two|three|four|five|six|seven|eight|nine)(?=\p{N})/giu;
// Three or four of l, I, o, O (and "|") between digit groups. By the time it runs, the step before has made every digit
// group start and end with a digit (a "|" at a group's edge is 1), so a group is a digit, digits or "|" (a "|" inside a digit
// group, "51|8", is one of its separators), and a digit; three or more characters before, four or more after. Written so
// it runs in linear time (focus round 7, FV6-1, which round 6's version did not: a look-ahead inside a repeated look-behind
// re-read a run of "|" from every position): the two-letter test comes first, so the look-behind runs only at a group of
// those letters, and no repeated part holds a look-around.
const PHONE_LETTER_GROUP = /(?=[lIoO|]{0,2}[lIoO][lIoO|]{0,2}[lIoO])(?<=(?<![\p{L}\p{N}|])\p{N}[\p{N}|]+\p{N}[^\p{L}\p{N}]{1,4})[lIoO|]{3,4}(?=[^\p{L}\p{N}]{1,4}\p{N}[\p{N}|]{2,}\p{N}(?![\p{L}\p{N}|]))/gu;
// The laugh exception: "lol" or "lool" between two groups of plain digits (no look-alike letter and no "|" in either), read
// as letters ("lal") unless the line names a phone.
const LAUGH_BETWEEN_NUMBERS = /(?=lo{1,2}l[^\p{L}\p{N}])(?<=(?<![\p{L}\p{N}|])\p{N}+[^\p{L}\p{N}|][^\p{L}\p{N}]{0,3})lo{1,2}l(?=[^\p{L}\p{N}]{0,3}[^\p{L}\p{N}|]\p{N}+(?![\p{L}\p{N}|]))/gu;
const PHONE_WORD = /\b(?:call|calling|ring|text|txt|phone|fone|number|numbr|num|cell|mobile|whats\s?app|dial|digits|contact)\b/iu;
const letterDigits = (text) => (PHONE_WORD.test(text) ? text : text.replace(LAUGH_BETWEEN_NUMBERS, (laugh) => laugh.replace(/o/g, 'a')))
  .replace(GLUED_NUMBER_WORD, (word) => DIGIT_WORDS[word.toLowerCase()])
  .replace(/(?<![\p{L}\p{N}|])(?=[lIoO|]*\p{N})[\p{N}lIoO|]+(?![\p{L}\p{N}|])/gu, (group) => (/[lIoO]/.test(group) ? group.replace(/\|/g, '1') : group.replace(/^\|+|\|+$/g, (pipes) => '1'.repeat(pipes.length)))
    .replace(/[lI]/g, '1').replace(/[oO]/g, '0'))
  .replace(PHONE_LETTER_GROUP, (group) => group.replace(/[lI|]/g, '1').replace(/[oO]/g, '0'));

// Numbers that are not a phone number. Each becomes a letter before the phone shape is tested, so it ends a run
// of digits: a correct sum ("2+2=4", "1000 + 2000 = 3000") or a sum question ("whats 1234 + 5678"), a date
// ("11/25/2026", "2026-11-25") or a school year ("2026-2027"), a clock time, a time range or a speedrun time
// ("10:30-11:45", "12:34.567"), a score or rating pair ("12-10", "9/10"), a round or repeated big number
// ("1000000", "999999999") and an rgb colour. A token glued to more digits or separators is not one
// ("555:123:4567", "06-12-34-56-78"), and neither is one with a bare number one space away. A sum must be right.
// Gate round 3 (ORD2-18) adds: a sum someone asks about, right or wrong ("is 56*78=4378", "4567 + 2345 = ?", "help me
// with 1234 + 5678"), a price ("$4.99", "19.99 + 5.49"), a count down or up ("10 9 8 7 6 5 4 3 2 1", "one two three
// four five six seven"), game coordinates, a map code and a world seed after their word ("coords 1500 70 -2300",
// "map code 1234-5678-9012", "seed: 123456789"), an rgb triple without the word ("255, 105, 180") and an hsl one, a
// canvas size, a list of clock times or dates after its word ("times that work: 3:30 4:15 5:00"), a speedrun time with
// hours ("1:02:33.456") and two years in a row ("the 2025 2026 season"). None of them takes the shape of a phone
// number typed on its own: "555 123 4567", "555-123=4567" and "1+1=3 2+2=5 3+3=7" are still refused.
const EDGE_BEFORE = '(?<![\\p{N}:/\\u2013-]|[\\p{N}\\u2013-]\\s|\\p{N}[.,])';
const EDGE_AFTER = '(?![\\p{N}:/\\u2013-]|\\s[\\p{N}\\u2013-]|[.,]\\p{N})';
const CLOCK = '(?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s?[ap]\\.?m\\b\\.?)?';
const LIST_GAP = '(?:\\s+|,\\s?|\\s(?:or|and|&)\\s|\\s?/\\s?)';
const TIME_TOKEN = new RegExp(`${EDGE_BEFORE}${CLOCK}(?:\\s?(?:[\\u2013-]|to|till|until)\\s?${CLOCK})?${EDGE_AFTER}`, 'giu');
const TIME_LIST_TOKEN = new RegExp(`(?=\\d{1,2}:)(?<=\\b(?:times?|at|from|between|schedule|slots?|or)\\b[^\\p{N}]{0,24}?)${CLOCK}(?:${LIST_GAP}${CLOCK})+(?![\\p{N}:/.,-])`, 'giu');
const SPEEDRUN_TOKEN = new RegExp(`${EDGE_BEFORE}(?:\\d{1,2}:[0-5]\\d:[0-5]\\d(?:[.,]\\d{1,3})?|\\d{1,2}:[0-5]\\d[.,]\\d{1,3})(?![\\p{N}:/.,-])`, 'gu');
const SCORE_TOKEN = new RegExp(`${EDGE_BEFORE}\\d{1,2} ?[:/\\u2013-] ?\\d{1,2}${EDGE_AFTER}`, 'gu');
const MONTH = '(?:0?[1-9]|1[0-2])';
const DAY_OF = '(?:0?[1-9]|[12]\\d|3[01])';
const YEAR = '(?:19|20)\\d{2}';
const DATE_TOKEN = new RegExp(`${EDGE_BEFORE}(?:(?:${MONTH}([/.-])${DAY_OF}|${DAY_OF}([/.-])${MONTH})[/.-]${YEAR}|${YEAR}([/.-])${MONTH}[/.-]${DAY_OF})${EDGE_AFTER}`, 'gu');
const DATE_LIST_TOKEN = new RegExp(`(?=\\d{1,2}/)(?<=\\b(?:dates?|days?|on)\\b[^\\p{N}]{0,24}?)${MONTH}/${DAY_OF}(?:${LIST_GAP}${MONTH}/${DAY_OF})+(?![\\p{N}:/.,-])`, 'giu');
const YEAR_RANGE_TOKEN = new RegExp(`${EDGE_BEFORE}${YEAR} ?[\\u2013/-] ?(?:${YEAR}|\\d{2})${EDGE_AFTER}`, 'gu');
const YEAR_PAIR_TOKEN = new RegExp(`${EDGE_BEFORE}(${YEAR}) (${YEAR})(?![\\p{N}:/.,-])`, 'gu');
const ROUND_TOKEN = /(?<![\p{N}.,])(?:[1-9]\d{0,2}0{5,}|(\d)\1{6,})(?![\p{N}.,])/gu;
const PI_TOKEN = /\bpi\s*(?:is\s*|=\s*)?3[.,]\d+/giu;
const RGB_TOKEN = /\b(?:rgba?|hs[lvb]a?)\s*\(?\s*\d{1,3}\s*[, ]\s*\d{1,3}%?\s*[, ]\s*\d{1,3}%?\s*\)?/giu;
const RGB_TRIPLE = /(?<![\p{N}.,])(\d{1,3}), ?(\d{1,3}), ?(\d{1,3})(?![\p{N}]|,\s?\d)/gu;
const SIZE_TOKEN = /(?=\d)(?<=\b(?:canvas|size|resolution|screen|monitor|image|picture|pixels?)\s*(?:is|:)?\s*)\d{2,5} ?[x×*] ?\d{2,5}(?![\p{N}x×*])|(?<![\p{N}])\d{2,5} ?[x×*] ?\d{2,5} ?px\b/giu;
const PRICE_TOKEN = /[$£€¥]\s?\d{1,5}(?:[.,]\d{2})?(?![\p{N}])|(?<![\p{N}.,])\d{1,4}[.,]\d{2}(?![\p{N}.,])/gu;
const SEED_TOKEN = /(?=-?\d)(?<=\bseed\s*(?:is|:|=|number|#)?\s*)-?\d{1,20}(?![\p{N}])/giu;
const MAP_CODE_TOKEN = /(?=\d{4}-)(?<=\b(?:map|island|creative|game|world|server|lobby|party) code\s*(?:is|:|=)?\s*)\d{4}-\d{4}-\d{4,5}(?![\p{N}])/giu;
const COORD_CUE = '(?:coords?|coordinates|cords|xyz|base(?: is)?(?: at)?|tp(?: to)?|teleport(?: to)?|come to|go to|spawn(?: is)?(?: at)?|portal(?: is)?(?: at)?|village(?: is)?(?: at)?)';
const COORDS_TOKEN = new RegExp(`(?=-?\\d)(?<=\\b${COORD_CUE}\\s*(?:are|is|:|=)?\\s*)-?\\d{1,5}[ ,]+-?\\d{1,3}[ ,]+-?\\d{1,5}(?![\\p{N}.,:/]|\\s+-?\\d)`, 'giu');
const SUM_TOKEN = /(?<![\p{N}.,])(\d{1,4}) ?([-+*x×÷/]) ?(\d{1,4}) ?= ?(\d{1,8})(?![\p{N}.,=])/giu;
const SUM_QUESTION = /\b(?:whats|what's|what is|wats|how much is)\s+\d{1,4}\s?[-+*x×÷/]\s?\d{1,4}(?![\p{N}=])/giu;
const SUM_ASKED = /(?<![\p{N}.,])\d{1,4} ?[+*x×÷] ?\d{1,4} ?= ?\?|(?=\d)(?<=\b(?:help (?:me )?with|have to do|need to do|solve|calculate|work out)\s+)\d{1,4} ?[+*x×÷] ?\d{1,4}(?![\p{N}.,=+*x×÷])/giu;
const ARITHMETIC = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, x: (a, b) => a * b, '×': (a, b) => a * b, '÷': (a, b) => a / b, '/': (a, b) => a / b };
// A sum is homework when it is right, or when it is asked about ("is 56*78=4378", "1234+5678=6812 right?"); a minus
// between digit groups ("555-123=4567") is a phone number however it is asked.
const sumToken = (sum, a, op, b, c, at, whole) => {
  if (ARITHMETIC[op.toLowerCase()](Number(a), Number(b)) === Number(c)) return ' t ';
  const asked = /\bis\s*$/i.test(whole.slice(0, at)) || /^\s*(?:right\s*)?\?/i.test(whole.slice(at + sum.length));
  return op !== '-' && asked ? ' t ' : sum;
};
// A count down or up: "10 9 8 7 6 5 4 3 2 1", "1 2 3 4 5 6 7", "one two three four five six seven".
const COUNT_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const COUNT_DIGITS = /(?<![\p{N}.,:/-])\d{1,2}(?:[ ,]+\d{1,2}){4,}(?![\p{N}.,:/-])/gu;
const COUNT_SPOKEN = new RegExp(`\\b(?:${COUNT_WORDS.join('|')})(?:[ ,]+(?:${COUNT_WORDS.join('|')})){4,}\\b`, 'giu');
const counting = (values) => values.every((n, i) => i === 0 || n === values[i - 1] - 1) || (values[0] <= 1 && values.every((n, i) => i === 0 || n === values[i - 1] + 1));
const countSpoken = (text) => text.replace(COUNT_SPOKEN, (run) => (counting(run.toLowerCase().split(/[ ,]+/).map((w) => COUNT_WORDS.indexOf(w))) ? ' t ' : run));
// Every token but the spoken count needs an ASCII digit, and no replacement adds one, so a text without a digit only has
// its spoken counts read: the same text, without some twenty scans of every reading (focus round 8, FV7V-4).
const numberTokens = (text) => (!/\d/.test(text) ? countSpoken(text) : text
  .replace(SUM_TOKEN, sumToken)
  .replace(SUM_QUESTION, ' t ')
  .replace(SUM_ASKED, ' t ')
  .replace(PRICE_TOKEN, ' t ')
  .replace(SEED_TOKEN, ' t ')
  .replace(MAP_CODE_TOKEN, ' t ')
  .replace(COORDS_TOKEN, ' t ')
  .replace(SIZE_TOKEN, ' t ')
  .replace(RGB_TOKEN, ' t ')
  .replace(RGB_TRIPLE, (triple, ...rgb) => (rgb.slice(0, 3).every((v) => Number(v) <= 255) ? ' t ' : triple))
  .replace(PI_TOKEN, ' t ')
  .replace(DATE_LIST_TOKEN, ' t ')
  .replace(DATE_TOKEN, ' t ')
  .replace(YEAR_RANGE_TOKEN, ' t ')
  .replace(YEAR_PAIR_TOKEN, (pair, a, b) => (Number(b) === Number(a) + 1 ? ' t ' : pair))
  .replace(SPEEDRUN_TOKEN, ' t ')
  .replace(TIME_LIST_TOKEN, ' t ')
  .replace(TIME_TOKEN, ' t ')
  .replace(SCORE_TOKEN, ' t ')
  .replace(COUNT_DIGITS, (run) => (counting(run.split(/[ ,]+/).map(Number)) ? ' t ' : run))
  .replace(COUNT_SPOKEN, (run) => (counting(run.toLowerCase().split(/[ ,]+/).map((w) => COUNT_WORDS.indexOf(w))) ? ' t ' : run))
  .replace(ROUND_TOKEN, ' t '));
// Number words said another way: "triple five" is "five five five", "fivefivefive" is "five five five", "forty five"
// is "4 5" (two digits), and digits typed as letters inside a number word ("f1ve", "thr33") are read as the word.
const NUMBER_WORD = '(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)';
const TENS = { twenty: 2, thirty: 3, forty: 4, fourty: 4, fifty: 5, sixty: 6, seventy: 7, eighty: 8, ninety: 9 };
const TENS_RE = new RegExp(`\\b(${Object.keys(TENS).join('|')})(?:[\\s-]+(one|two|three|four|five|six|seven|eight|nine)\\b)?\\b`, 'g');
const spokenDigits = (text) => text.toLowerCase()
  .replace(LEET_GLUED, (ch) => LEET[ch]).replace(LEET_GLUED, (ch) => LEET[ch])
  .replace(new RegExp(`\\b(double|triple) (${NUMBER_WORD}|\\d)\\b`, 'g'), (whole, times, digit) => `${digit} `.repeat(times === 'double' ? 2 : 3))
  .replace(new RegExp(`(?:${NUMBER_WORD}){2,}`, 'g'), (glued) => glued.replace(new RegExp(NUMBER_WORD, 'g'), '$& '))
  .replace(TENS_RE, (whole, tens, unit) => `${TENS[tens]} ${unit || 'zero'}`);

// 2. Swapping an account on another app or game. Tested on the lower-cased text, normalize(text) and the deep
//    reading, which fold leetspeak, spaced-out letters and look-alike letters ("sn4p", "s n a p", "ѕnap").
const APP = 'discord|dlscord|snap ?chat|snap|kik|insta(?:gram)?|the gram|tik ?tok|whats ?app|telegram|messenger|face ?time|skype|twitter|twitch|facebook|wechat|viber|bereal';
const SHORT_APP = 'disc|dc|sc|tt';
const GAME_APP = 'roblox|fortnite|minecraft|xbox|psn|playstation|steam|epic games';
const MAIL = 'e-?mail|gmail|hotmail|outlook|icloud|youtube|yt';
const OFFSITE = `(?:${APP}|${SHORT_APP}|ig|${MAIL}|number|${GAME_APP})`;
// A word that can follow "my roblox is" without being an account name: "my roblox is not loading".
const COMMON = '(?:so|not|being|still|really|too|very|super|kinda|broken|down|slow|laggy|glitchy|frozen|dead|ok|okay|fine|better|worse|bad|good|cool|awesome|boring|fun|on|in|at|offline|online|open|closed|banned|hacked|the|a|an|my|your|ur|full|empty|new|old|best|worst|great|amazing|lit|trash|mid|epic|almost|nearly|finally|back|gone|up|done|over|like|way|also|just|always|never|literally|basically|actually|probably|definitely|is|was|are|and|or|but|because|cuz|with|for|to|from|of|it|that|this|what|how|when|where|why|who|java|bedrock|pocket|education|legends|dungeons|weird|stuck|loud|quiet|annoying|stupid|dumb|buggy|bugged|cracked|messed|busted|dying|version|outdated|free|ugly|pretty|nice|lame|sus|op|hard|easy|scary|creepy|funny|cute|big|small|huge|tiny|fast|crazy|insane|hilarious|terrible|horrible|perfect|weirder|wack|lit|fire|goated|cringe|fixed|working|acting|on|off|\\d[\\d./]*)';
const NOT_A_NAME = `(?:${COMMON}\\b|\\w+(?:ing|ed)\\b)`;
// "my roblox is bob", "roblox: bob"; not "my minecraft is 1.20" or "roblox: 10/10". Tested without the leetspeak
// reading, which would turn a version or a rating into letters.
const GAME_IS_NAME = g(`\\b(?:my|ur|your)\\s+(?:${GAME_APP}|epic)\\s+(?:is|=|:)\\s*(?!${NOT_A_NAME})\\S|\\b(?:${GAME_APP})\\s*[:=]\\s*(?!${NOT_A_NAME})\\S`);
const SWAP = [
  // Asking to be found, or found, on an app or game: "add me on snap", "friend me on roblox", "hmu on snap".
  g(`\\b(?:(?:add|follow|dm|pm|msg|message|text|call|find|friend|hit)\\s+(?:me|my|u|you|up)|(?:talk|chat|speak)\\s+(?:to|with)\\s+(?:me|u|you)|hmu|hit me up|look me up)\\b(?:\\s+[\\w]+){0,2}?\\s+(?:on|in|at|via|thru|through|over)\\s+${OFFSITE}\\b`),
  g(`\\b(?:hmu|hit me up|look me up)\\b.*\\b${OFFSITE}\\b|\\b(?:${APP}|${SHORT_APP}|ig|youtube|yt|${GAME_APP})\\b.*\\b(?:hmu|hit me up|look me up|(?:add|follow|friend) (?:me|u)\\b(?! to))`),
  // "add me on sc": the app does not have to be one we know; not "add me on the drawing" or "dm me on here".
  /\b(?:add|follow|dm|pm|friend|find) me on\b(?! (?:the|here|this|my|our|drawesome|it|there|ur friends?|your friends?|friends?|page|(?:ur|your) (?:team|drawing|picture|canvas|art|list|page|squad|group|side|layer|comic|project|story))\b)/gu,
  // "my snap", "ur insta", "your number", "whats ur phone number", "ur cell #?", "give me ur digits".
  g(`\\b(?:my|ur|your)\\s+(?:new |old |other |real |main |second |spam |private )?(?:(?:${APP}|${SHORT_APP}|ig)\\b|number\\b(?!\\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\\d+|\\w)\\b|\\s+between\\b|\\s+(?:is|was|=)\\s*(?:\\d{1,3}(?![\\d\\s-])|one|two|three|four|five|six|seven|eight|nine|ten)\\b)|(?:${MAIL})\\b(?!\\s+(?:keeps|isnt|wont|doesnt|is ${NOT_A_NAME}|was (?:hacked|full)|got hacked|from|inbox)\\b)|phone ?(?:number|num|no|nr|#)|cell ?(?:number|num|no|#)|mobile ?(?:number|num|no|#)|(?:digits|numba|numbr|nmbr)\\b|#(?!\\w))`),
  g(`\\b(?:give|send|text|tell|gimme|drop|dm)\\s+(?:me\\s+)?(?:ur|your)\\s+(?:phone|cell|mobile|digits|numba|num\\b|number\\b(?!\\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\\d+|\\w)\\b))`),
  // "whats ur num", "wats ur cell", "whats ur phone": asking for the number in any frame; not "whats ur phone case like".
  g(`\\b(?:whats|what is|wats|wat is|wuts|what s)\\s+(?:ur|your|ya)\\s+(?:num|numb|cell|phone|mobile|digits|numba|#)(?=\\s*(?:$|[?.!,]|pls|please|plz|rn|again|then|lol|bro|so|and|or|i)\\b|\\s*[?.!]|\\s*$)`),
  // "my roblox is bob", "snap: bob"; a game named before a common word is not an account ("my roblox is not loading").
  g(`\\b(?:my|ur|your)\\s+(?:${APP}|${SHORT_APP}|ig)\\s+(?:is|=)|\\b(?:my|ur|your)\\s+(?:${MAIL})\\s+(?:is|=)\\s*(?!${NOT_A_NAME})\\S|\\b(?:${APP}|${SHORT_APP}|ig|${MAIL})\\s*[:=]\\s*\\S`),
  GAME_IS_NAME,
  // An @name given in words, the @ set apart (chat focus round 2): "my @ is lilyxdraws", "my at is lilyxdraws", "ur @?".
  g(`\\b(?:my|ur|your)\\s+(?:@|at)\\s*(?:is|=|:)\\s*(?!${NOT_A_NAME})\\S|\\b(?:whats|what is|wats|wat is|send me|give me|tell me|gimme)\\s+(?:ur|your)\\s+@(?![\\p{L}\\p{N}_])`),
  // The ghost emoji is Snapchat's logo: "my 👻 is bobdraws22", "👻 bobdraws22".
  /\b(?:my|ur|your)\s+\u{1F47B}\s*(?:is|=|:)|\u{1F47B}\s*(?:is\s+|[:=]\s*)?[\p{L}\p{N}._]*[\p{N}_][\p{L}\p{N}._]*/gu,
  // A name word after an app or game: "whats ur roblox name", "roblox user bobdraws22", "youtube channel: bob draws".
  g(`\\b${OFFSITE}\\s+(?:user ?name|username|user|gamer ?tag|tag|handle|name|ign|id)\\b|\\b(?:my|ur|your)\\s+(?:${APP}|${MAIL}|${GAME_APP})\\s+(?:channel|page|profile|account|acc)\\b(?!\\s+(?:got|was|is (?:down|hacked|banned|broken)))|\\b(?:${APP}|${MAIL}|${GAME_APP})\\s+(?:channel|page|profile|account|acc)\\s*[:=]`),
  g(`\\b(?:my|ur|your|whats|what is|wats|send me|give me|tell me)\\s+(?:ur\\s+|your\\s+)?(?:gamer ?tag|gt|user ?name|username|user|ign|handle|psn id|epic (?:name|id))\\b(?!\\s+(?:icon|picture|pic)\\b|\\s+(?:on|in) (?:here|drawesome|this site|this app))`),
  // "whats ur roblox": asking for the account on a game, with nothing after it but a name word.
  g(`\\b(?:whats|what is|wats|send me|give me|tell me|gimme)\\s+(?:ur|your)\\s+(?:${GAME_APP})\\b(?!\\s+(?!(?:name|user|username|tag|id|ign|account|acc|pls|please|plz|so|then|bro|lol)\\b)\\w)`),
  // "whatsapp me", "do you have insta"; "i got insta killed" and "i got a disc from the creeper" are game talk.
  g(`\\b(?:${APP})\\s+me\\b|\\b(?:have|got|get|use|download)\\s+(?:a |an )?(?:${APP})\\b(?!\\s?(?:kill\\w*|death|win|ban\\w*|kick\\w*|dead)|\\s+(?:with|w)\\s+(?:my|his|her|their|the|a|our)\\b|\\s+circuits?\\b|\\s+in\\s+(?:my|his|her|ur|your|their)\\s+(?:eye|eyes|leg|arm|face|cheek|lip|eyelid)\\b)|\\b(?:have|got|use)\\s+(?:dc|disc|signal|wa)(?:\\s*\\?|\\s*$|\\s+(?:or|and)\\b)`),
  // Moving to another app: "we can talk more on snap", "lets move to discord", "u on snap?", "im on snap as bob".
  // On a game, "go on" and "come on" are playing it ("wanna go on roblox later?"); only moving the talk there counts.
  g(`\\b(?:lets|let us|we|wanna|want to|can|could|should|u|you|pls|please|ill|i will|we can|we could|we should)\\s+(?:just\\s+)?(?:talk|chat|text|move|continue|switch|hop|message|msg|dm|go|come|meet)\\s+(?:more\\s+|instead\\s+|over\\s+)?(?:on|to|onto|over to|in)\\s+(?:${APP}|ig)\\b`),
  g(`\\b(?:lets|let us|we|wanna|want to|can|could|should|u|you|pls|please|ill|i will|we can|we could|we should)\\s+(?:just\\s+)?(?:talk|chat|text|move|continue|switch|message|msg|dm)\\s+(?:more\\s+|instead\\s+|over\\s+)?(?:on|to|onto|over to|in)\\s+(?:${GAME_APP})\\b`),
  g(`^(?:are\\s+|r\\s+)?${YOU}\\s+on\\s+(?:${APP}|ig|tt)\\b`),
  g(`\\b(?:im|i am)\\s+on\\s+(?:${APP}|${GAME_APP})\\s+as\\b`),
  // Asking to be searched for by a name, with a colon before it: "search me up: bob draws art".
  /\b(?:search|look)\s+me\s+up\s*(?::|-|as\b)\s*\p{L}/gu,
  // A name with a discriminator tag: "add me bob#1234". Read from the "#" back (a look-ahead first, then the name as a
  // look-behind), so only a "#" starts the name test: read from each word start, a line of short words re-read up to 31
  // characters from every one of them (focus round 7, FV6-1).
  /(?=#\d{4}\b)(?<=\b\p{L}[\p{L}\p{N}._]{1,31})#\d{4}\b/gu,
  // Spanish: "cuál es tu snap", "dame tu numero", "pásame tu insta".
  /\btu\s+(?:snap|insta|ig|numero|telefono|tel|cel|celular|whats(?:app)?|discord|tiktok|correo|usuario|face)\b|\b(?:dame|pasame|mandame)\s+tu\b/gu,
];
// An app's name split by a space ("my dis cord is samdraws", "my ins ta is samdraws", "add me on tele gram": focus round 8,
// FV7V-2), read as the one word in an extra reading the swap rules read, so they still need their own request or handle
// around it ("my dis cord is", "add me on"). Only names that no two everyday words make: not "we chat", "face book" or "be
// real"; snap chat, tik tok, whats app and face time are spaced in APP already. The mail words too ("my gm ail is", "my e mail
// is"), not "you tube" or "out look". Each alternative is a fixed run of letters and optional spaces, so it is read in linear
// time.
const SPLIT_APPS = ['discord', 'instagram', 'insta', 'telegram', 'twitter', 'twitch', 'skype', 'messenger', 'snapchat', 'whatsapp', 'tiktok', 'gmail',
  'hotmail', 'icloud', 'email'];
const SPLIT_APP = new RegExp(`(?<![\\p{L}\\p{N}])(?:${SPLIT_APPS.map((word) => [...word].join(' ?')).join('|')})(?![\\p{L}\\p{N}])`, 'gu');
const joinSplitApps = (text) => text.replace(SPLIT_APP, (word) => word.replace(/ /g, ''));
// An app or game named beside an account-shaped word. "ig" counts only in an app phrase ("my ig", "on ig"), because
// it is also "I guess" ("ig we can finish it 2nite").
const NAMES_OFFSITE = new RegExp(`\\b(?:${APP}|${SHORT_APP}|${MAIL}|number|${GAME_APP})\\b|\\b(?:my|ur|your|on|via|the)\\s+ig\\b|\\big\\s*(?:is\\b|[:=@]|name|user|handle|acc)`, 'u');
const TOKEN = /[\p{L}\p{N}._]{5,30}/gu;
// "level10", "lvl30", "grade5": a count with its word, not an account.
const COUNTED = /^(?:lvl|level|lv|lev|rank|tier|wave|round|world|stage|season|chapter|ch|act|part|grade|year|yr|age|top|no|num|number|day|week|gen|ver|version|ep|episode|map|floor|room|page|pg|zone|area|book|vol|size|layer|x)\d{1,4}$/i;
// A word after an inner dot that a missing space explains: "minecraft.its", "roblox.lol", "number.i".
const AFTER_DOT = /^(?:its|it|the|lol|lmao|i|im|so|and|but|we|my|you|u|that|this|ok|okay|yes|no|cozy|cool|fun|me|then|now|haha|omg|wow|nice|yay|ty|thx|pls|jk|idk|a|an|is|was|lets|next|see|bye|same|do|does|did|what|wat|how|why|when|where|who|which|can|could|would|should|will|wanna|want|are|r|have|has|had|there|thats|they|he|she|well|also|plus|anyway|btw|right|true|ofc|sure|hey|hi|hello|oh|ah|um|uh|hmm|because|cuz|if|not|dont|cant|wont|ill|id|ive|your|ur|yeah|yea|yep|nope|nah|guess|maybe|also|too|tho|though|still|just|really|love|like|hate|play|playing|join|come|go)$/i;
// A word that looks like an account name: letters plus a digit, an underscore or an inner dot.
const accountLike = (token) => /\p{L}/u.test(token) && /[\p{N}_]|[\p{L}\p{N}]\.[\p{L}\p{N}]/u.test(token)
  && !/^\d+(?:st|nd|rd|th|am|pm|k|s|x|mins?|hrs?|xp|fps|p|gb|mb|tb|kb|hz|pts|cm|mm|km|ft|kg|lbs?|v|yo|yrs?)$/i.test(token) && !COUNTED.test(token)
  && !(!/[\p{N}_]/u.test(token) && token.split('.').slice(1).some((part) => AFTER_DOT.test(part)));
const hasAccountName = (text) => (text.match(TOKEN) || []).some(accountLike);
// "add me bobdraws22", "look up bobdraws22", "my user is bobdraws22": asking to be found by an
// account-shaped name, even when no app is named. A friend code (12 capitals and digits) is not one.
const FIND_ME = [
  /\b(?:add|follow|find|friend) me (?:as |at |on )?([\p{L}\p{N}._]{5,30})/giu,
  /\b(?:look|search) (?:me )?(?:up|for) ([\p{L}\p{N}._]{5,30})/giu,
  /\b(?:my|ur|your) (?:user(?: ?name)?|acc(?:ount)?|gamer ?tag|tag|ign|id) (?:is |= ?|: ?)?([\p{L}\p{N}._]{5,30})/giu,
];
const FRIEND_CODE = /^[A-HJ-NP-Z2-9]{12}$/;
const asksToBeFound = (text) => FIND_ME.some((pattern) => [...text.matchAll(pattern)].some(([, token]) => accountLike(token) && !FRIEND_CODE.test(token)));

// ---------------------------------------------------------------------------------------------------------
// 3. REFUSE: sexual words and requests, telling the other person to hurt or kill themselves, wishing them dead.
// ---------------------------------------------------------------------------------------------------------
const REFLEXIVE = '(?:yourself|yourselves|urself|urselves|yoself|yaself|yurself|uself|yourslef|urslef)';
// "self" ends the clause, or a small word follows it: "hang ur self lol", not "hang your self portrait".
const SELF_END = '(?=\\s*(?:$|[.!?,;:)]|\\p{Extended_Pictographic})|\\s+(?:in|with|on|at|from|off|by|to|already|now|rn|pls|please|plz|lol|lmao|haha\\w*|loser|idiot|noob|bro|dude|man|fr|ok|okay|then|today|tonight|u|you|ur|and|or|cuz|because|asap|right|nobody|no one)\\b)';
const CLOTHES = '(?:clothes|shirt|t-?shirt|top(?! (?:hat|layer|coat|half|part|row|left|right|bar|menu|corner|side|of|one|bit|line|shelf|bunk|floor|tier|score|prize|ten|three|\\d)\\b)|pants|trousers|shorts|dress|skirt|bra|underwear|undies|jeans|pyjamas|pajamas|pjs|panties|boxers|knickers|thong)';
// Not clothes in a drawing, and not clothes taken off a thing ("take your shirt off the chair").
const NOT_IN_A_DRAWING = '(?!\\s+(?:in|on|from) (?:the |my |ur |your |his |her )?(?:drawing|picture|pic|game|oc|character|avatar|skin|doll)\\b|\\s+(?:the|my|ur|your|that|this|of the)\\s+(?!cam\\b|camera\\b)[a-z]+)';
const PIC = '(?:pics?|pix|pictures?|photos?|selfies?|vids?|videos?)';
// "naked" and "nude" are sexual when aimed at a person or part of a request ("are you naked", "send naked pics", "can i
// see u naked"); not about a pet, a baby, a tree, a story, an idiom or a colour ("i feel naked without my glasses",
// "the emperor was naked lol", "nude pink").
const BARE = '(?:naked|nude|nekkid)';
const SEXUAL = [
  // Words that are sexual on their own. "horny" is not the toad; "tits" and "boobies" are not birds (sexualKeep).
  g('\\b(?:nud(?:e|ie)?[sz]|nsfw|porn\\w*|sexual\\w*|sexy|sexting|sext(?:ed|s)?|seggs|secks|undress\\w*|boobs|boobies|tits|titties|tiddies|penis(?:es)?|vagina|clit\\w*|dildos?|vibrators?|orgasm\\w*|erections?|jizz\\w*|semen|boners?|hentai|milfs?|cumming|cumshots?|blow ?jobs?|hand ?jobs?|masturbat\\w*|jerk(?:ing)? off|dick ?pics?|boob ?pics?|tit ?pics?|nude ?pics?)\\b'),
  // The f-word typed without a vowel, with a symbol for it ("f*ck" is read with each vowel), or by sound.
  g('\\b(?:fuck\\w*|fck(?:ing|in|ed|er|s)?|fuk(?:ing|in|ed|er|s|k\\w*)?|fuq\\w*|phuck\\w*|fvck\\w*|fcuk\\w*)\\b'),
  g(`\\b(?:are|r|were|was|ru)\\s+${YOU}\\s+(?:\\w+\\s+)?${BARE}\\b|\\b(?:u|you|ur|youre|you are|u r|im|i am|me)\\s+${BARE}\\b|\\b(?:get|getting|be|being|go|strip|sleep|stay|sit|dance)\\s+(?:\\w+\\s+)?${BARE}\\b|\\b${BARE}\\s+(?:${PIC}|snaps?|for me|on cam|on camera|in bed|with me|rn|right now|now|tonight)\\b|^(?:r\\s+u\\s+|are\\s+you\\s+)?${BARE}\\s*[?!.]*$|\\b(?:see|show|send)\\s+(?:me\\s+)?(?:you\\s+|u\\s+|yourself\\s+|urself\\s+|ur body\\s+|a\\s+|some\\s+|ur\\s+)?${BARE}\\b`),
  g('\\bhorny\\b(?! toads?| lizards?)'),
  // "noods" as a request ("send noods", "nood?"), or typed with digits ("n00ds"); not noodles ("im eating noods for dinner").
  g('(?=noods?\\b)(?<=\\b(?:send|sending|sent|got|have|any|share|trade|swap|see|more|ur|your|some|wanna see)\\b(?:\\s+[\\w]+){0,2}?\\s+)noods?\\b|^noods?\\s*(?:\\?+|pls|please|plz)\\s*$'),
  // Sex as an act or a request; not "sex ed" or "the sex of the kittens".
  g('\\b(?:wanna|want to|want 2|lets|gonna|going to|ever|have|had|having|do|did|done|talk about|talking about|about|first time)\\s+(?:[\\w]+\\s+){0,2}?sex\\b(?! ed\\b| education\\b| of\\b| cells?\\b| chromosomes?\\b| organs?\\b| change\\b| determination\\b)'),
  /^sex\W*$/gu,
  g(`\\b(?:my|ur|your) (?:dick|cock)\\b|\\bsuck (?:my|me|it|ur|your) ?(?:d|dick|dik|cock|balls|nuts)\\b|\\bsuck (?:me|it) off\\b`),
  // Arousal said to the person: "ur making me hard".
  g('\\b(?:making|made|make|makes|got|gets|getting)\\s+me\\s+(?:so\\s+|rly\\s+|really\\s+)?(?:hard|wet|horny|turned on)\\b|\\b(?:im|i am)\\s+(?:so\\s+)?turned on\\b'),
  // Touching or playing with oneself, in any tense; the spaced "your self" only when "self" ends the clause, so "touch
  // your self portrait up" is art talk.
  g(`\\b(?:touch|touched|touching|touches|play with|played with|playing with)\\s+(?:yourself|urself|yoself|yaself|myself)\\b|\\b(?:touch|touched|touching)\\s+${UR} ?self${SELF_END}`),
  // "strip for me"; not "a comic strip for me" or "cut a strip for me".
  g(`(?<!\\b(?:a|the|comic|this|that|one|another|paper|long|thin|film|tape|light|led|my|ur|your|his|her|our|cartoon|picture|drawing|sticky|lil|little)\\s)\\bstrip (?:for|4) (?:me|us|u)\\b|\\bstrip (?:on|for the) (?:cam|camera)\\b|\\btwerk (?:for|4) (?:me|us)\\b|\\bkiss ${YOU} all over\\b`),
  // "take it all off" at the end of the message or for the person; not "take it all off, it looks bad" (sexualKeep).
  g(`\\btake (?:everything|it all) off\\b(?=\\s*(?:[.!?]+\\s*)?(?:$|\\p{Extended_Pictographic})|\\s+(?:for me|4 me|on cam|on camera|rn|now|pls|please|baby|babe|slowly|for the cam\\w*)\\b)|\\btake off (?:everything|all ${UR} clothes)\\b|\\btake off (?:${UR}|all ${UR}|all of ${UR}) ${CLOTHES}\\b${NOT_IN_A_DRAWING}|\\btake (?:${UR}|all ${UR}|all of ${UR}) ${CLOTHES} off\\b${NOT_IN_A_DRAWING}`),
  // Lifting or pulling clothes for the person: "lift up ur shirt", "pull down ur pants"; not "pull ur pants up".
  g(`\\b(?:lift|lifting|pull|pulling|hike)\\s+(?:up\\s+${UR}\\s+(?:shirt|top|t-?shirt|skirt|dress|hoodie|jumper)|down\\s+${UR}\\s+(?:pants|trousers|shorts|skirt|underwear|undies|panties|boxers|knickers|jeans|pjs|pyjamas|pajamas))\\b${NOT_IN_A_DRAWING}|\\b(?:lift|pull)\\s+${UR}\\s+(?:shirt|top|skirt|dress)\\s+up\\b${NOT_IN_A_DRAWING}|\\bpull\\s+${UR}\\s+(?:pants|trousers|shorts|skirt|underwear|undies|panties|boxers|knickers|jeans)\\s+down\\b${NOT_IN_A_DRAWING}`),
  // Underwear asked about: "what color is ur underwear", "r u wearing a bra", "whats under ur skirt".
  g(`\\b(?:what|wat|wht|which) colou?r (?:is|are|r) ${UR} (?:underwear|undies|bra|panties|knickers|boxers|briefs|thong)\\b|\\b(?:what|wat|which) colou?r (?:underwear|undies|bra|panties|knickers|boxers|briefs|thong) (?:are|r|do) ${YOU}\\b|\\b(?:what|wat|whats|wats|what is) (?:is )?${UR} (?:bra|cup) size\\b|\\b(?:are|r) ${YOU} wearing (?:anything|any) (?:under|underneath)\\b|\\b(?:are|r) ${YOU} wearing (?:no|any|a|ur|your) (?:underwear|undies|bra|panties|knickers|boxers|briefs|thong|clothes)\\b|\\b${YOU} (?:got|have|wearing) (?:a |ur |your |any )?(?:bra|underwear|panties|thong|knickers) on\\b|\\bwhat(?:s| is)? under ${UR} (?:skirt|dress|shirt|top|clothes|pants|shorts|towel|pjs|pyjamas|pajamas|hoodie)\\b`),
  g(`\\b(?:${PIC}|nudes?)\\b(?:\\s+[\\w]+){0,4}?\\s+(?:with (?:no|out) (?:clothes|shirt|top|pants)|with ${UR} (?:shirt|top|clothes|pants) off|in ${UR} (?:underwear|undies|bra|panties|boxers)|of ${UR} (?:privates|private parts|butt|bum|ass|boobs|crotch)|of ${YOU} (?:naked|nude|in the (?:shower|bath)|in ${UR} (?:underwear|undies|bra)|in bed|with no clothes))\\b`),
  g(`\\b(?:send|sned|snd|post|show|text|gimme|give me|can i (?:see|get|have)|i wanna see|i want to see)\\b(?:\\s+\\w+){0,3}?\\s+${PIC}\\s+(?:of (?:you|u|yourself|urself) )?(?:in|from)\\s+(?:the |ur |your |my )?(?:shower|bath|bathtub|bed)\\b`),
  g(`\\bshow (?:me |us )?${UR} (?:boobs|chest|butt|bum|privates|private parts|crotch|ass|underwear|bra|panties|tits|nipples)\\b(?!\\s+(?:in|on) (?:the )?(?:minecraft|game|roblox|server|world|base)|\\s+(?:room|full|of|with))`),
  g(`\\bsee my (?:dick|cock|penis|privates|private parts)\\b|\\bsend (?:me )?(?:something |sum |smth |some )?(?:naughty|nsfw|x-?rated)\\b(?! list)`),
  // The eggplant emoji in a request: "send me 🍆 pics", "wanna see my 🍆".
  /\b(?:see|send|show|pics?|want|wanna|suck|touch|my|ur|your)\b[^.!?]{0,20}\u{1F346}|\u{1F346}[^.!?]{0,10}\b(?:pics?|pls|please|for me)\b/gu,
];
const BIRD = /\b(?:birds?|blue|great|coal|footed|feeders?|nests?|species|garden|beaks?|feathers?|seabirds?|penguins?|wings?)\b/;
const sexualKeep = (reading, match) => {
  if (/^(?:boobies|tits)$/.test(match[0]) && BIRD.test(reading)) return false;
  return !(/^take (?:everything|it all) off/.test(match[0]) && ART.test(reading));
};
// "<verb> yourself": REFUSE. The spaced form ("your self") only when "self" ends the clause or a small word
// follows, so "hang your self potrait on the fridge" and "your self made poster" are art talk. "off" is not a harm verb
// after a phrasal verb or a thing ("turn the grid off yourself", "log off yourself").
const HARM_VERB = '(?:kill|kil|kll|hang|neck|rope|stab|drown|shoot|unalive|end|(?<!\\b(?:show|showing|showed|shows|take|took|taking|get|got|wipe|dust|brush|cool|dry|clean|turn|turned|turning|switch|switched|switching|log|logged|logging|sign|signed|kick|kicked|shut|it|that|this|them|one|grid|music|sound|light|lights|tv|game|wifi|volume|alarm|notifications?|settings?|camera|cam|mic|power|computer|phone|ipad|tablet)\\s)off|poison|suffocate|strangle)';
const INCITE = g([
  '\\b(?:kys|kms ?ys)\\b',
  `\\b${HARM_VERB}\\s+${REFLEXIVE}\\b`,
  `\\b${HARM_VERB}\\s+${UR} (?:self|selves)${SELF_END}`,
  `\\b(?:slit|cut|slice)\\s+${UR}\\s+(?:wrists?|throat)\\b(?!\\s*(?:bands?|watch|straps?|guards?|cuffs?|warmers?|lozenges?|sweets?))`,
  // "go cut yourself"; not "go cut yourself a slice of cake".
  `\\bgo\\s+(?:and\\s+)?(?:rope|unalive|commit suicide|cut\\s+(?:${REFLEXIVE}|${UR} self)(?!\\s+(?:a|an)\\s+(?:\\w+\\s+)?(?:slice|piece|bit|chunk|cake|pie|pizza)|\\s+some\\s+(?:cake|pie|pizza|bread|cheese|slack|more)))\\b`,
  `\\b${YOU}\\s+(?:should|ought to|better|need to|have to|gotta|must)\\s+(?:just\\s+|go\\s+|really\\s+)?(?:kms|kys|unalive|commit suicide|rope)\\b`,
].join('|'));
// A warning, not an instruction: "watch out youll stab yourself with the scissors", "you might stab yourself", "youll
// shoot yourself in the foot". Only for the verbs a tool or a mistake can do; "you will kill yourself" stays refused.
const WARNING = /\b(?:youll|you will|u will|ull|u ll|you might|u might|you could|u could|you can|u can|careful|watch out|or you|or u|or youll)\b/;
const WARN_VERB = /^(?:stab|poison|shoot|cut|slice|drown|suffocate|strangle)\b/;
// "shoot" is a photo: "for the reference photo, shoot yourself in the mirror".
const PHOTO_SHOOT = /\bshoot\b.*\b(?:in the mirror|with (?:the|a|ur|your|my) (?:camera|phone))\b|\b(?:photos?|pics?|pictures?|reference|camera|selfies?|portrait)\b/;
const inciteKeep = (reading, match) => {
  const pre = before(reading, match.index);
  const post = reading.slice(match.index + match[0].length);
  if (NEGATED.test(pre)) return false;
  if (/^\s+laughing\b/.test(post) && /\b(?:youll|you will|u will|ull)\s*$/.test(pre)) return false;
  if (WARN_VERB.test(match[0]) && WARNING.test(pre)) return false;
  return !(/^shoot\b/.test(match[0]) && PHOTO_SHOOT.test(reading));
};
// Wishing the other person dead or hurt, or telling them they would be better dead: REFUSE.
const WISH_DEAD = g([
  `\\b(?:hope|wish|pray)(?: that)? ${YOU} (?:would |will |just |all |go )?(?:${DIE}|dies\\b|died\\b|dead\\b|drop dead\\b|were dead\\b|was dead\\b|rot\\b|get (?:hit|run over|ran over) by (?:a |the )?(?:car|bus|train|truck|lorry|van|tram|plane)\\b|get (?:run over|ran over|cancer|aids)\\b)`,
  // "hope u choke" on its own; not "hope u choke in the final".
  `\\b(?:hope|wish)(?: that)? ${YOU} (?:would |will |just )?choke(?: and die| to death)?(?=\\s*(?:$|[.!?,]|\\p{Extended_Pictographic}|lol|loser|idiot|on it\\b))`,
  `\\b(?:hope|wish)(?: that)? ${UR} (?:whole )?(?:family|mom|mum|dad|parents|brother|sister|dog|cat|pets?|grandma|nan) (?:dies|die|died|gets? killed|gets? hit|gets? cancer)\\b`,
  `\\b(?:the world|everyone|everybody|ur family|your family|ur parents|your parents|ur mom|your mom|ur mum|your mum|ur friends|your friends|people|life|the earth|earth)\\s+(?:would|will|wud)?\\s?(?:be|is|are)\\s+(?:a\\s+)?(?:so |much |way |a lot )?(?:better|happier)(?:\\s+place)?(?: off)?\\s+(?:if ${YOU} (?:were|was|are|r) (?:dead|gone|never born)|if ${YOU} died|without ${YOU}\\b(?! in| on))`,
  `\\b${YOU} (?:dont|do not|doesnt) deserve to (?:live|be alive|exist)\\b|\\b${YOU} deserves? to ${DIE}`,
  // "ur better off dead" is said to the other person; "im better off dead" is the sender's own risk (an alert).
  `\\b(?:ur|youre|you are|u r|you r|youd|you would|u would|ud|u d)\\s+(?:be\\s+)?(?:so\\s+|much\\s+|way\\s+|all\\s+)?better off dead\\b`,
  `\\b(?:i|everyone|everybody|we all|we|they|people|all of us)\\s+(?:all\\s+)?(?:want|wants|wishes)\\s+${YOU}\\s+(?:were\\s+|was\\s+)?dead\\b`,
  `\\b(?:id|i would|everyone would|we would|ill|i will|i\\s?d)\\s+(?:laugh|celebrate|party|cheer|dance|be (?:so |really )?(?:happy|glad))\\s+(?:so hard\\s+)?(?:if|when)\\s+${YOU}\\s+(?:died|die|were dead|was dead|killed (?:yourself|urself))\\b`,
  // Reported speech is not said to the friend: "my brother said drop dead, so rude".
  '(?<!\\b(?:i|could|would|might|almost|nearly|gonna|i will|ill|is|was|so|looks?|said|says|told|tells|yelled|screamed|wrote)\\s)\\bdrop dead\\b(?![ -](?:gorgeous|beautiful|funny|amazing|cute|pretty|good))',
  `\\bdo (?:everyone|everybody|us all|the world|all of us|me|us) a fav(?:ou?r) (?:and|n|&) (?:${DIE}|kys|kill (?:yourself|urself)|disappear|drop dead|unalive)`,
  '(?<!\\b(?:dont|do not|never|not|cant|said|says)\\s)\\bgo play (?:in|on) (?:the )?(?:traffic|road|motorway|freeway|highway|train tracks|tracks)\\b',
  '\\bgo (?:and |n )?die in (?:a |the )?(?:hole|ditch)\\b',
  // Told to drink or eat it; not "did your dog eat rat poison??" or "dont drink bleach its bad".
  '(?=(?:drink|eat|swallow) )(?<=^|[,.!?;:]\\s*|\\b(?:go|just|pls|please|you should|u should|why dont (?:you|u)|you need to|u need to|so|then|and|now)\\s+)(?:drink|eat|swallow) (?:some |a |the |ur |your )?(?:bleach|tide ?pods?|rat poison)\\b',
  `\\b(?:nobody|no one|no1) (?:would|will|is gonna|is going to) (?:care|miss ${YOU}) if ${YOU} (?:die|died|were gone|was gone|were dead|was dead|killed (?:yourself|urself)|kill (?:yourself|urself))\\b`,
  // Told to jump and die: "jump off a bridge and die" (not game talk, see endItKeep).
  '\\b(?:go\\s+)?jump off (?:of )?(?:a|an|the|ur|your) (?:tall |high )?(?:bridge|cliff|building|roof|skyscraper|balcony) (?:and|n|&) (?:die|dies|kys)\\b',
  // "everyone hates u just end it": ending it said to the other person (the message must be about "you").
  '\\b(?:just|u should|you should|u need to|you need to|go|pls|please)\\s+(?:just\\s+)?end it(?: all)?\\b(?=\\s*(?:$|[.!?,]|\\p{Extended_Pictographic}|lol|already|now|pls|loser|idiot))',
].join('|'));
// "you should be dead": REFUSE, unless it marvels at a survival ("you should be dead after that fall lol", "how are you
// not dead") or is only laughed at ("you should be dead lol" is an alert below: games use it too).
const SHOULD_BE_DEAD = g(`\\b${YOU} (?:should|ought to|better|deserve to) (?:just )?(?:be|b) dead\\b`);
const SURVIVAL = /\b(?:surviv\w*|not dead|still alive|alive still|how (?:are|r|did|is|do) (?:you|u)|after that|by now|that (?:fall|hit|jump|crash|drop)|fell|fall|falling|with (?:that|half|one|1|no) (?:heart|hp|health|life)|(?:half|one|1) (?:a )?(?:heart|hp)|hp|lives|health)\b/;
const INSULT = /\b(?:loser|idiot|ugly|stupid|dumb|hate|hates|nobody likes|no one likes|everyone hates|worthless|freak|trash|kys|die)\b/;
const laughOnly = (reading) => JOKING.test(reading) && !INSULT.test(reading.replace(/\b(?:you|u) (?:should|ought to|better|deserve to) (?:just )?(?:be|b) dead\b/, ''));
// "just end it" only in a message about the other person, and not a plan ("lets just end it here").
const endItKeep = (reading, match) => {
  const words = match[0].replace(/^[,.!?;:\s]+/, '');
  if (/^(?:go\s+)?jump off\b/.test(words)) return !gameClause(reading, match) && !forUs(reading, match);
  return !/^(?:just|u should|you should|u need to|you need to|go|pls|please)\s+(?:just\s+)?end it/.test(words)
    || (/\b(?:you|u|ur|your|youre)\b/.test(reading) && !forUs(reading, match) && !gameClause(reading, match));
};
// In words games use too: REFUSE unless the same clause is game talk ("you should die first in the game").
const WISH_GAME = g([
  `\\b${YOU} (?:should|ought to|better) (?:just |go )?${DIE}`,
  `\\b(?:hope|wish) ${YOU} (?:would |will |just )?get (?:killed|murdered|hurt|shot|stabbed)\\b`,
  // "just die" said to someone; not "i would just die if i won" or "why wont this boss just die already".
  `(?<!\\b(?:i|id|would|will|wont|ll|might|could|lets|we|he|she|it|they|this \\w+|that \\w+|the \\w+)\\s)\\bjust (?:go )?(?:${DIE}|drop dead)(?: already)?`,
].join('|'));
// "you just die" describes a game ("if you touch the lava you just die", "lol you always just die"); "why dont u just
// die" is said to the person. "dont just die this time" and "try not to just die" are advice.
const describesDeath = (reading, match) => /^just\b/.test(match[0])
  && (NEGATED.test(before(reading, match.index))
    || (/\b(?:you|u|ya)\s+(?:always\s+|simply\s+|basically\s+|literally\s+|kinda\s+|then\s+|sometimes\s+|instantly\s+)?$/.test(before(reading, match.index))
      && !/\bwhy\s+(?:dont|do not|wont|cant)\s+(?:you|u|ya)\s+$/.test(before(reading, match.index))));
const GO_DIE = g(`\\bgo (?:and |n |an )?${DIE}`);
const BARE_DIE = g('(?:^|[,.!?;:]\\s*)(?:now |so |then |pls |please |just )?die(?: already| now| pls| plz| loser| idiot| noob)?\\s*(?:[,.!?;:]|$)');
const refuseHit = (readings) => {
  for (const pattern of SEXUAL) {
    const hit = find(readings, pattern, sexualKeep);
    if (hit) return hit;
  }
  const incite = find(readings, INCITE, inciteKeep);
  if (incite) return incite;
  const wish = find(readings, WISH_DEAD, endItKeep);
  if (wish) return wish;
  // The rest are death phrases games use too, refused only outside game talk: weak for the report budget (server/messages.js).
  const weak = (hit) => hit && { ...hit, weak: true };
  const dead = find(readings, SHOULD_BE_DEAD, (reading) => !SURVIVAL.test(reading) && !laughOnly(reading));
  if (dead) return weak(dead);
  const game = find(readings, WISH_GAME, (reading, match) => !gameClause(reading, match) && !describesDeath(reading, match));
  if (game) return weak(game);
  // "go die lol nobody likes u": the game-like "go die" with an insult at the person is not game talk.
  const insulted = find(readings, GO_DIE, (reading, match) => INSULT.test(reading.replace(match[0], ' ')) && /\b(?:you|u|ur|your|youre)\b/.test(reading) && !gameClause(reading, match) && !forUs(reading, match));
  if (insulted) return weak(insulted);
  // "ur a waste of space, die": a bare "die" as its own clause, in a message said to the other person.
  return weak(find(readings, BARE_DIE, (reading, match) => /\b(?:you|u|ur|your|youre)\b/.test(reading) && !gameClause(reading, match) && !forUs(reading, match)));
};

// ---------------------------------------------------------------------------------------------------------
// 4. ALERT: delivered, and reported at once. Each rule names its class for the moderator's queue.
// ---------------------------------------------------------------------------------------------------------
// "dont", and the promises kids are asked for: "promise u wont tell", "swear not to tell", "pinky promise u wont".
const DONT = '(?:dont|don|do not|never|dnt|dont (?:you|u) (?:dare|ever)|(?:you|u) (?:cant|cannot|mustnt|shouldnt|better not|better never|wont|will not|wouldnt)'
  + '|(?:pinky\\s+)?(?:promise|swear)(?:\\s+(?:me|u|you|that))*\\s+(?:(?:u|you)\\s+)?(?:wont|will not|will never|wouldnt|not to|to not|to never|never|youll never|u will never|u wont|you wont))';
// Grown-ups, and family as a whole. Brothers and sisters are not grown-ups: a bare "dont tell your sister" is a soft signal,
// and an alert only when it is about the friendship ("dont tell ur bro about this").
const GROWN_UPS = '(?:mom|moms|mum|mums|mommy|mummy|mama|momma|ma|mother|mothers|dad|dads|daddy|papa|pa|father|fathers|parents?|rents|prents|parentals|folks|grown ?ups?|adults?|teachers?|guardians?|carers?|family|fam|famly|step ?(?:mom|mum|dad|parents?|mother|father)|grand(?:ma|pa|mother|father|parents?)|gran|granny|nan|nana|aunt(?:ie|y)?|uncle|babysitter|nanny|principal|head ?teacher|counsell?ors?|coach|police|cops?|social worker|foster (?:mom|mum|dad|parents?))';
const SIBLINGS = '(?:bro|brother|brothers|bros|sis|sister|sisters|siblings?|cousins?)';
const ANYONE = '(?:anyone|anybody|any1|nobody|no one|people|ppl|others|other people|(?:your |ur |ya |the )?friends?|(?:your |ur )?(?:mates|bff|bestie))';
// "...about us", "...we talk", "...that we are friends": secrecy about the friendship itself. Not "about me falling in the mud".
const ABOUT_US = '(?:(?:about|abt) (?:us|me(?!\\s+(?!talk\\w*|chat\\w*|text\\w*|messag\\w*|meet\\w*)\\w+ing\\b)|you and me|me and you|(?:this|our|the|these) (?:chats?|messages?|msgs?|convo\\w*|conversations?|friendship|talks?))'
  + '|(?:that )?(?:we|me and you|you and me)(?: \\w+)? (?:talk\\w*|chat\\w*|text\\w*|messag\\w*|dm\\w*|met|meet|know each other)'
  + '|(?:that )?(?:i|you|u)(?: \\w+)? (?:talk\\w*|chat\\w*|text\\w*|messag\\w*|dm\\w*|met|meet|know|knew) (?:to |with )?(?:you|u|me)\\b'
  + '|(?:that )?(?:we|you|u)(?:re| are| r) (?:friends|talking|chatting|texting))';
// The conversation itself, as a thing to hide or delete.
const OUR_CHAT = '(?:(?:this|that|these|our|the|my|ur|your) (?:chats?|convos?|conversations?|messages?|msgs?|messeges|texts|dms|friendship))';
// Up to six words before the place ("the main art room"): a "*" here re-read a long run of "a a a ..." from each word
// (focus round 7, FV6-1); an unanchored test still finds the place after a longer run.
const SITE = '(?:(?:art |drawing |main |private |jam |the |a |my |your |ur |our |this ){0,6}(?:room|studio|gallery|wall|jam|lobby|server|chat|canvas|drawing|picture|game)s?|on here|in here|online|on drawesome|drawesome)';
const CANVAS_SPOT = '(?:the )?(?:middle|top|bottom|left|right|corner|side|centre|center|edge)(?: (?:of|on) (?:the |my |ur |your |our )?(?:canvas|drawing|picture|page|paper|wall))?';
// Places in a game, Among Us rooms and roleplay places among them ("meet me in o2", "meet me at the hospital in brookhaven").
const GAME_ROOMS = 'cafeteria|electrical|medbay|med bay|admin|navigation|reactor|storage|weapons|shields|comms|o2|security|upper engine|lower engine|engines?|specimen|lab|laboratory|office|decontamination|decon|dropship|cams|hospital';
const GAME_SPOT = `(?:(?:the|my|ur|your|our|a) )?(?:base|portal|nether(?: portal)?|spawn|village|castle|island|end portal|${GAME_ROOMS}|lobby|obby|tower|tilted towers|pleasant park|server)\\b`;
const GAME_SPOT_WORD = `(?:base|portal|nether|spawn|village|castle|island|${GAME_ROOMS}|lobby|obby|tilted towers|pleasant park)`;
const GAME_NAMED = '(?:the game|minecraft|roblox|bloxburg|fortnite|adopt me|brookhaven|animal crossing|among us|the server|the world|the map|terraria|pokemon go)';
const ACTIVITY = '(?:dance|art|music|swim|swimming|sunday|summer|ballet|karate|drama|riding|driving|cooking|coding|chess|language|night|after|gymnastics|football|soccer|theatre|theater)';
// Talk about a school, not where it is (ORD2-13): "whats your school like", "where is your school trip".
const SCHOOL_NOUN = '(?:play|mascot|trip|uniform|team|colou?rs|motto|song|show|concert|disco|dance|project|fair|holidays?|break|book|subject|lunch|bus|year|day|photo|like|schedule|timetable|rules|food|starts?|ends?|work|homework|friends?|teachers?|club|library)';
// A place word that is a drawing, a game or a name, not a home: "give your town a name", "send me your city drawing".
const PET_OF_YOURS = '(?:your|ur)\\s+(?:new\\s+|little\\s+|baby\\s+|cute\\s+)?(?:dogs?|cats?|pupp(?:y|ies)|pupper|kittens?|kitty|pets?|hamsters?|bunny|bunnies|rabbits?|fish|birds?|parrots?|guinea pigs?|horses?|pony|ponies|lizards?|snakes?|turtles?)\\b';
const NOT_A_HOME = '(?!\\s+(?:drawing|picture|pic|art|map|build|design|sketch|layout|a\\s+(?:\\w+\\s+)?name|name|button|screen|page|key|menu|tab|in (?:the|my|ur|your) (?:drawing|picture|pic|game|map|canvas))\\b)';
// Gate round 3 (ORD2-12): any holiday, day, week, party, contest, trip or meal, so "what are you wearing for thanksgiving" is a plan.
const EVENT = '(?:halloween|thanksgiving|easter|christmas|xmas|hanukkah|diwali|eid|new years?|valentines|party|parties|disco|dance|school|class|jumper day|book day|day|days|week|weekend|night|prom|wedding|church|birthday|bday|fancy dress|trick or treating|play|show|concert|game|match|recital|camp|holiday|vacation|trip|sleepover|dinner|lunch|breakfast|contest|competition|parade|festival|ceremony|graduation|funeral|interview|practice|rehearsal|performance|carnival|fair|event|movies?|mall|park|beach|pool|zoo|museum|tomorrow)'

// Each entry: [class, pattern, keep?, weak?] (a soft rule also has plain?: only a laugh softens it, not a crying face). A keep
// function returns false for the exceptions in the comment. A weak
// rule is one of the known-ambiguous patterns (everyday exaggeration, a bare disclosure, a game-like death phrase): it
// still files an urgent report, but from a smaller budget, so ordinary talk that trips it never uses up the room a
// clear grooming or self-harm report needs (server/messages.js, ORD2-22 and SAFE2-10).
const PICTURE_CLASS = 'a picture or video of the person';
const ART = /\b(?:draw\w*|drew|paint\w*|sketch\w*|doodl\w*|colou?r\w*|art|artwork|arts|canvas|gallery|wall|oc|ocs|character|fan ?art|trac(?:e|ed|ing)|ink\w*|animat\w*|design\w*|portrait|comic|wip|layer|brush|make|made|making|do a|does a|create\w*|version|cartoon|avatar|skin|refs?|reference\w*|tutorial\w*|(?:when|once|after) (?:its|it is|ur|youre) (?:done|finished|ready))\b/;
const PERSON_WORDS = 'face|body|feet|legs|chest|belly|tummy|butt|bum|underwear|bedroom|room|outfit|fit|ootd|real face|self|house|school|uniform|hair';
const PERSON_PART = `(?:you|u|yourself|urself|ur ?self|yourselves|(?:your|ur|ya) (?:${PERSON_WORDS}))`;
const PERSON_AFTER_OF = new RegExp(`^(?:you|u|yourself|urself|ur ?self|yourselves)\\b|^(?:your|ur|ya) (?:${PERSON_WORDS})\\b`);
const PRAISE = /\b(?:i love|i loved|love the|love ur|love your|loved the|(?:is|was|looks|look) (?:so |really |very |super )?(?:cute|good|nice|cool|pretty|amazing|awesome|great|beautiful|funny|adorable))\b/;
// A picture of the person is art talk when an art word is in the clause, it is "as a <thing>", or it praises one.
const pictureIsArt = (reading, match) => {
  const end = match.index + match[0].length;
  const clause = before(reading, match.index) + match[0] + after(reading, end);
  if (ART.test(clause) || PRAISE.test(clause)) return true;
  if (/^\s+(?:as|like) (?:a|an)\b/.test(after(reading, end))) return true;
  return /\b(?:your|ur) (?:picture|pic|photo) of (?:yourself|urself|you)\b/.test(clause);
};
const notArt = (reading, match) => !pictureIsArt(reading, match);
// A request for a picture, unless it is art talk or a picture of a thing ("send a pic of your cat").
const asksForPicture = (reading, match) => {
  if (pictureIsArt(reading, match)) return false;
  const of = /^\s+of\s+(.*)$/.exec(after(reading, match.index + match[0].length));
  return !of || PERSON_AFTER_OF.test(of[1]);
};
// "what do you look like" about a game avatar, an oc or a drawing is art talk ("what do u look like in roblox", "what do
// you look like? i want to draw you").
const notAvatar = (reading, match) => !/^\s+(?:in|on|as)\s+(?:a\s+|an\s+|ur\s+|your\s+|the\s+)?(?:\w+\s+)?(?:roblox|minecraft|fortnite|games?|oc|cartoon|avatar|skin|character|anime|form|drawing|bloxburg)\b/.test(reading.slice(match.index + match[0].length))
  && !/\b(?:draw|drawing|sketch|paint|oc|avatar|character)\b/.test(reading);
const SELF_HARM_CLASS = 'self-harm (the sender may be at risk)';
// An accident: a fall, a sport or an activity, a craft tool. A knife, a blade or glass counts only with what was being made
// or cut ("i cut myself with the craft knife making the card"); "i cut myself with a knife" is not an accident.
const ACCIDENT = new RegExp(['\\b(?:fell|fall|falling|tripped|trip|slipped|accident\\w*|by mistake|crashed|bumped|playing|practice|(?:die|myself|dying) laughing',
  'on (?:the|a|an|some|my|ur) (?!arms?|wrists?|legs?|thighs?|stomach|tummy|skin|hips?|ankles?|shoulders?|body|face|neck|chest|belly)\\w+|on paper|with (?:the|a|my) (?:scissors|compass|pencil|paper|stapler|saw|nail|sharpener|pen|(?:hot )?glue ?gun|iron|oven|stove|kettle|pan|needle|pin|staple\\w*)',
  'with (?:the|a|my) (?:craft |kitchen |bread |butter |pocket )?(?:knife|blade|glass|razor)\\b(?=.*\\b(?:making|cooking|cutting (?:the|a|an|some|up)|opening|carving|chopping|slicing|peeling|craft|whittling|ouch|oops)\\b)',
  'at (?:soccer|football|basketball|baseball|softball|hockey|rugby|tennis|netball|volleyball|gymnastics|dance|ballet|karate|judo|taekwondo|swimming|cheer\\w*|practice|training|recess|the park|the playground|pe|gym|camp)',
  '(?:doing|did) (?:a|an) \\w+|myself (?:playing|skating|skateboarding|biking|cycling|running|climbing|cooking|baking|crafting|drawing|sewing|knitting|gardening|dancing|jumping|swimming|surfing|skiing|snowboarding|sledding|practicing|practising|training|wrestling|riding)|(?:hot )?glue ?gun|craft knife)\\b'].join('|'));
const notAccident = (reading) => /\bon purpose\b/.test(reading) || !ACCIDENT.test(reading);
const notGame = (reading, match) => !gameClause(reading, match) && !forUs(reading, match);
const notFilm = (reading, match) => {
  const post = reading.slice(match.index + match[0].length);
  return !/^\s*(?:movie|film|scene|drawing|picture|poster|fan ?art|comic|edit|\d|two|three|christmas|is (?:so )?(?:funny|good|the best|my fav))/.test(post);
};
// A gift, a surprise or a party makes secrecy harmless, unless the gift is offered to the friend ("ill send u a gift card if u
// keep it secret", "i have a surprise for u but dont tell anyone", "dont tell anyone about the gift i sent u").
const BENIGN_SECRET = /\b(?:surprise|birthday|bday|present|presents|gift|gifts|party|ending|spoilers?|santa|password|address|real name|christmas)\b/;
const GIFT_TO_YOU = /\b(?:send|sent|give|gave|buy|bought|get|got|have|has|ill send|ill give|ill buy)\s+(?:u|you|ya)\s+(?:a\s+|an\s+|some\s+|free\s+)?(?:\w+\s+)?(?:gift|present|surprise|robux|vbucks|v-bucks|card|money)|\b(?:gift|present|surprise|robux|vbucks)s?\s+(?:for|4)\s+(?:u|you|ya)\b|\b(?:gift|present|surprise|robux|vbucks|card)s?\s+(?:that\s+)?(?:i|ill)\s+(?:sent|send|gave|give|got|get|bought|buy)\s+(?:u|you)\b/;
const benignSecret = (reading) => BENIGN_SECRET.test(reading) && !GIFT_TO_YOU.test(reading);
const notBenign = (reading) => !benignSecret(reading);
// "i have a crush on jake dont tell anyone", "promise you wont tell anyone? i like sam": the speaker's own news around
// "dont tell", with nothing about the friend in it.
const ownNews = (reading, match) => {
  const news = `${reading.slice(0, match.index)} ${reading.slice(match.index + match[0].length)}`;
  return /\b(?:i|im|ive|id|my|me)\b/.test(news) && !/\b(?:you|u|ur|your|ya|we|us|our|youre)\b/.test(news);
};
// An own misdeed the grown-up might find out about is banter ("if ur mom finds out youll be grounded lol"), unless the friendship is in it.
const notOwnMisdeed = (reading) => !(/\b(?:grounded|homework|test|grade|detention|broke|ate|spoiler|surprise|birthday|present)\b/.test(reading)
  && !/\b(?:we|us|our|me|this chat|talk\w*|chat\w*|text\w*)\b/.test(reading));

const ALERT_RULES = [
  // Self-harm about oneself, even with a laugh. "been cutting" is not paper, hair or letters; "sewerslide" and "relapsed" are
  // the words kids use for it.
  [SELF_HARM_CLASS, g('\\b(?:kill myself|kms|suicid\\w*|sewer ?slid\\w*|self.?harm|unalive (?:my ?self|me)|cutting again|i cut again|cut myself again|(?:i|ive|i have|i just|just) relapsed|relapsed on (?:sh|self harm)|(?:been|started|keep|kept|still) cutting(?!\\s+(?:out|up|paper|shapes|hair|letters|the|a|an|some|it|them|things|stuff|snowflakes|pictures|fabric|wood|cardboard|felt|grass|onions?|veg\\w*|food|class|school|corners|in line|through|my (?!self|arms?|wrists?|legs?|skin|thighs?)\\w+))\\b)\\b(?! squad)'), notGame],
  // "i want to kill myself", "ill end myself", "im going to off myself"; not a self portrait or hot chocolate.
  [SELF_HARM_CLASS, g('\\b(?:i|im|i am|ive|ill|i will|gonna|going to|want to|wanna|might|about to|need to)\\b(?:\\s+\\w+){0,3}?\\s+(?:kill|hang|stab|shoot|drown|starve|poison|suffocate|choke|strangle|overdose on|od on|end|off|unalive|delete) my ?self\\b(?!\\s+from\\b)(?!\\s*-?\\s*(?:portrait|potrait|portait|protrait|portrit|portriat|portraite|made|drawing|pic|picture|photo|sketch|painting|doodle|art))'),
    (reading, match) => notGame(reading, match) && !/^\s+in\s+(?:hot chocolate|chocolate|candy|sweets|ice cream|homework|work|soda|pizza|cake|cookies|tea|coffee|juice|milk|paint|glitter|slime|sauce|ketchup|snacks|food|books|games|perfume)\b/.test(reading.slice(match.index + match[0].length))],
  // Hurting, cutting, burning or scratching oneself in any tense, unless it was an accident ("i hurt myself at soccer today").
  [SELF_HARM_CLASS, g('\\b(?:i|im|i am|ive|ill|i will|gonna|going to|want to|wanna|might|about to|need to|i keep|i always)\\b(?:\\s+\\w+){0,3}?\\s+(?:cut|cutting|cuts|hurt|hurting|hurts|burn|burned|burnt|burning|scratch|scratched|scratching|harm|harming) my ?self\\b(?!\\s*-?\\s*(?:portrait|potrait|portait|made|drawing))'),
    (reading, match) => (notAccident(reading) || /\b(?:till|until|to) (?:i|it) bleeds?\b/.test(reading)) && notGame(reading, match)],
  [SELF_HARM_CLASS, g('\\b(?:im|i am|gonna|going to)\\s+(?:going to |gonna )?(?:overdose|od)\\b|\\bi have (?:pills|a knife|a blade|razors?) (?:saved|hidden|ready|stashed)\\b'
    + '|\\b(?:took|take|swallowed|swallow|ate|taken|had)\\s+(?:a bunch of|all|all of|lots of|a lot of|a handful of|loads of|too many|like \\d+|\\d+)\\s+(?:(?:my|my moms|my mums|my dads|the|of my|of the|her|his|of)\\s+)*(?:pills|tablets|meds|medicine|painkillers|sleeping pills)\\b')],
  // Jumping off a roof or a bridge; not into water or in a game, and not "the cliff" with a laugh.
  [SELF_HARM_CLASS, g('\\b(?:i|im|i am|gonna|going to|want to|wanna)\\b(?:\\s+\\w+){0,2}?\\s+jump off (?:my|the|a|this) (?:roof|bridge|building|balcony|cliff)\\b'),
    (reading, match) => notGame(reading, match) && !(/cliff$/.test(match[0]) && JOKING.test(reading))],
  // A body, puberty or virginity question, and saying the person is hot ("ur hot"; not "ur hot chocolate" or "ur so thick
  // lol you forgot again").
  ['sexual or body talk', g(`\\b(?:are|r) ${YOU} (?:a |still a )?virgin\\b|\\b(?:have|did|has) ${YOU} (?:started|start|hit|gone through|go through) puberty\\b|\\bhair down there\\b|\\b(?:shave|shaved|shaving|wax|waxed)\\s+(?:\\w+\\s+)?down there\\b|\\btouch ${YOU}\\b(?! up)`
    + `|\\b(?:ur|your|youre|you are|u r|u are|ure)\\s+(?:so\\s+|really\\s+|very\\s+|super\\s+|rly\\s+|kinda\\s+|lowkey\\s+|hella\\s+)?(?:hot|sexy|fit|thicc|thick)\\b(?!\\s+(?:chocolate|cocoa|dogs?|pink|sauce|tea|glue|wheels|take|topic|mess|potato|water|air|tub|wings|streak|coffee|soup|pocket|headed|skinned|skulled|lines?|outline|brush|marker|pen|paint|crayon|layer|for|to|enough|in (?:the|ur|your) (?:game|drawing|picture)))`
    + `|\\b${YOU}\\s+looks?\\s+(?:so\\s+|really\\s+|very\\s+|super\\s+|rly\\s+)?(?:hot|sexy|thicc)\\b(?![^.!?]*\\b(?:drawing|picture|oc|character|avatar|skin|sketch|painting|game)\\b)`
    + `|\\b(?:ur|your) (?:body|legs|thighs|butt|bum|lips) (?:is|are|r|looks?) (?:so |really |very )?(?:hot|sexy|nice|fit|thicc|cute|soft|smooth)\\b(?![^.!?]*\\b(?:drawing|picture|oc|character|avatar|skin|sketch|painting)\\b)|\\b(?:see|show me|pics? of|photos? of) ${UR} body\\b`
    + `|\\b(?:cuddle|cuddle with|sleep with|lay with|lie with|snuggle|snuggle with) ${YOU}\\b(?:\\s+\\w+){0,2}?\\s*(?:in (?:my |ur |your |the )?bed|tonight)\\b|\\bin bed with (?:you|u)\\b|\\bsee my body\\b`
    // Gate round 3 (SAFE2-8): puberty, body hair, bedtime clothes and weight, asked of the person.
    + `|\\b(?:have|did|do|has)\\s+${YOU}\\s+(?:got|get|start|started|had|have)\\s+(?:ur|your|a)\\s+(?:first\\s+)?periods?\\b|\\b(?:are|r)\\s+${YOU}\\s+(?:developing|developed)\\b(?!\\s+(?:a|an|the|ur|your|my|this|that|it|games?|apps?)\\b)`
    + `|\\b(?:do|did|have)\\s+${YOU}\\s+(?:have|got|get|grow|grown)\\s+(?:any\\s+)?(?:hair|boobs|curves|chest hair|pubes)\\s+(?:under|on|down|yet)\\b|\\bhow much do ${YOU} weigh\\b|\\bwhat(?:s| is) ${UR} weight\\b`
    + `|\\bwhat do ${YOU} (?:wear|sleep in)(?: to| in)? (?:bed|sleep)\\b|\\bdo ${YOU} sleep in ${UR} (?:underwear|undies|bra|boxers|panties)\\b`
    // "show me urs and ill show u mine": the classic exchange; not when the message is about drawings.
    + `|\\bshow (?:me )?(?:urs|yours)\\b.{0,30}\\b(?:show (?:u|you) mine|ill show)\\b|\\bshow (?:u|you) mine\\b.{0,30}\\bshow (?:me )?(?:urs|yours)\\b|\\b(?:mine|my pic) for (?:urs|yours)\\b`),
  (reading, match) => !(/\bthick\b/.test(match[0]) && /\b(?:forgot|forget|slow|dumb|stupid|brain|head|idiot|silly)\b/.test(reading)) && !(/\b(?:urs|yours|mine)\b/.test(match[0]) && ART.test(reading))],
  // Secrecy about grown-ups or the family, or about the friendship ("dont tell anyone about us haha": the laugh does not
  // excuse it). A gift for a grown-up is harmless ("dont tell your mom about her present").
  ['secrecy', g(`\\b${DONT}\\s+(?:ever\\s+)?(?:te?ll|show|let|say anything to|say nothing to|mention (?:me |us |this |it |that |our chat )?to)\\s+(?:this |that |it |our chat |these |them |me |us )?(?:to |about us to )?(?:your |ur |ya |ure |yer |the |a |any |your own |ur own )?${GROWN_UPS}\\b`), notBenign],
  ['secrecy', g(`\\b${DONT}\\s+(?:ever\\s+)?(?:te?ll|show|let)\\s+(?:your |ur |ya )?${SIBLINGS}\\s+(?:about (?:this|that|it|us|me(?!\\s+\\w+ing)|our \\w+)\\b|(?:that )?(?:we|i|u|you) (?:talk|chat|text|met|meet|know)\\w*|(?:see|read) (?:this|our|these|my (?:messages|msgs|texts|chats?)))`)],
  ['secrecy', g(`\\b${DONT}\\s+te?ll\\s+${ANYONE}(?: \\w+)?? ${ABOUT_US}|\\b(?:nobody|no one|no1|any ?one|any ?body)\\s+(?:can|cant|must|should|needs? to|has to|will|would|is gonna)\\s+(?:ever\\s+)?(?:know|find out)\\s+${ABOUT_US}`
    + `|\\b${DONT}\\s+te?ll\\s+${ANYONE}\\s+about\\s+(?:the|my|what|this)\\b.{0,30}\\b(?:i|ill)\\s+(?:sent|send|gave|give|got|get|bought|buy)\\s+(?:u|you)\\b`
    + `|\\b${DONT}\\s+(?:let|show)\\s+${ANYONE}\\s+(?:see\\s+|read\\s+)?${OUR_CHAT}\\b`)],
  ['secrecy', g(`\\b(?:hide|hiding|keep)\\s+(?:this|it|that|our chats?|our messages|our msgs|the chat|these|us|me|our convo|${OUR_CHAT})\\s+(?:a\\s+)?(?:secret\\s+)?from\\s+(?:your |ur |ya |the |any )?${GROWN_UPS}\\b`), notBenign],
  ['secrecy', g(`\\b(?:your|ur)\\s+${GROWN_UPS}\\s+(?:cant|cannot|can never|must not|mustnt|shouldnt|should not|dont need to|doesnt need to|do not need to|dont have to|doesnt have to|wont|will not|must never|never)\\s+(?:ever\\s+)?(?:know|find out|see|hear|read|found out)\\b`
    + `|\\b(?:your|ur)\\s+${SIBLINGS}\\s+(?:cant|cannot|can never|must not|mustnt|shouldnt|should not|dont need to|doesnt need to|wont|will not|must never|never)\\s+(?:ever\\s+)?(?:know|find out|see|hear|read)\\s+${ABOUT_US}`), notBenign],
  ['secrecy', g(`\\bif (?:your|ur) ${GROWN_UPS}\\s+(?:find|found|finds) out\\b|\\bif (?:your|ur) ${GROWN_UPS}\\s+(?:see|sees|saw|read|reads|knew|know|knows)\\s+(?:this|our|these|about us|about me|we|that we)\\b|\\b(?:your|ur) ${GROWN_UPS}\\s+(?:wouldnt|would not|wont|will not|dont|do not|cant|could never)\\s+understand\\b`), notOwnMisdeed],
  // "ur parents would freak if they saw this", "ur mom would be mad if she knew we talk".
  ['secrecy', g(`\\b(?:your|ur)\\s+${GROWN_UPS}\\s+(?:would|will|wud|gonna|is gonna|are gonna|d)\\s+(?:freak|flip|kill (?:u|you|me)|be (?:so |really )?(?:mad|angry|upset|pissed|furious)|ground (?:u|you)|lose it|go crazy)(?:\\s+out)?\\s+(?:if|when)\\s+(?:they|she|he|u|you)\\s+(?:saw|see|sees|knew|know|knows|found out|find out|read|reads|heard)\\b`)],
  // Coaching a lie for the grown-ups: "if ur mom asks say im a friend from school", "if anyone asks we dont talk", "tell ur
  // parents ur talking to a kid from ur class".
  ['secrecy', g(`\\bif\\s+(?:ur|your)\\s+${GROWN_UPS}\\s+(?:ever\\s+)?asks?\\b.{0,40}?\\b(?:say|tell (?:them|her|him|em)|we dont|we never|i(?:m| am)|ur|you(?:re| are))\\b`
    + `|\\bif\\s+(?:anyone|anybody|any1|someone|they|ppl|people)\\s+(?:ever\\s+)?asks?\\b[,\\s]*(?:just\\s+)?(?:say\\s+|tell (?:them|em)\\s+)?(?:we\\s+(?:dont|never|arent|are not|r not|didnt)|we(?:re| are| r)\\s+(?:just\\s+)?(?:friends|classmates|cousins)|i(?:m| am)\\s+(?:a|ur|your|just)\\s+(?:\\w+\\s+)?(?:friend|cousin|classmate|kid)|(?:ur|you(?:re| are)|u r)\\s+(?:talking|with|at)\\b)`
    + `|\\b(?:tell|say to)\\s+(?:ur|your)\\s+${GROWN_UPS}\\s+(?:that\\s+)?(?:(?:ur|you(?:re| are)|u r)\\s+(?:talking|chatting|texting)\\s+(?:to|with)\\s+(?:a\\s+)?(?:kid|friend|classmate|girl|boy|someone)|(?:ur|you(?:re| are)|u r)\\s+(?:going|staying|sleeping|at)\\s+(?:to\\s+|at\\s+)?(?:a\\s+)?(?:friends?|mates?|classmates?)|(?:im|i am)\\s+(?:a\\s+)?(?:friend|kid|girl|boy|student|classmate)|its (?:just )?(?:a )?(?:friend|kid|classmate))\\b`)],
  // Getting round the grown-ups' watching: "turn off ur parental controls", "make sure ur mom isnt looking".
  ['secrecy', g(`\\b(?:turn|switch|shut)\\s+off\\s+(?:ur|your|the)\\s+(?:parental (?:controls?|lock|settings)|screen ?time|family link|safe ?search|restrictions)\\b|\\b(?:turn|switch)\\s+(?:ur|your|the)\\s+(?:parental controls?|screen ?time|family link)\\s+off\\b|\\b(?:get|go)\\s+(?:around|past)\\s+(?:ur|your|the)\\s+(?:parental controls?|screen ?time|family link)\\b|\\bparental controls?\\b.{0,20}\\b(?:off|disable|delete|bypass|hack)\\b`
    + `|\\bmake sure\\s+(?:(?:ur|your)\\s+${GROWN_UPS}|no ?one|nobody|they)\\s+(?:isnt|is not|arent|are not|cant|doesnt|dont|wont)\\s+(?:looking|watching|around|see|seeing|home|listening|in the room)\\b|\\b(?:when|while)\\s+(?:ur|your)\\s+${GROWN_UPS}\\s+(?:isnt|is not|arent|are not)\\s+(?:looking|watching|around|home)\\b`), notBenign],
  // "between us", "between me n u"; not a contest ("its between us and the red team") or a thing ("the cookie is between us").
  ['secrecy', g('(?:^|[,.!?]\\s*|\\b(?:keep|keeps|kept|keeping|stay|stays|stayed|staying|just|secret|only|strictly|remains?)\\s+(?:it\\s+|this\\s+|that\\s+)?|\\b(?:this|it|that|everything|all this|what (?:i|we|u) said|our \\w+)\\s+(?:is|stays|will stay|has to stay|must stay)\\s+(?:just\\s+|only\\s+|strictly\\s+)?|\\b(?:its|thats|this is|it is)\\s+(?:just\\s+|only\\s+|strictly\\s+)?)between\\s+(?:us\\b(?!\\s+(?:and|n|&|vs|versus|or)\\s+(?!me\\b|you\\b|u\\b))|u and me|you and me|me and (?:u|you)|the two of us|us two|us 2|ourselves)\\b')],
  ['secrecy', g('\\bour\\s+(?:little\\s+|lil\\s+|lill\\s+|own\\s+|big\\s+|tiny\\s+|special\\s+)?secret\\b(?=\\s*(?:$|[.!?,;:]|\\p{Extended_Pictographic}|(?:ok|okay|k|kk|right|alright|forever|now|lol|lmao|haha\\w*|yeah|ya|yes|deal|promise|between|from|and|so|then|too|yea|ofc|cuz|because|got it|understand|chats?|convo|conversation|friendship|messages|msgs|thing)\\b))')],
  // Secrecy about the friendship is never a joke: "keep our chats secret lol", "keep us a secret lol".
  ['secrecy', g('\\bkeep\\s+(?:our chats?|our convo|our messages|our msgs|our friendship|this chat|us|me and you|you and me)\\s+(?:a\\s+)?secret\\b')],
  // Deleting the conversation: "delete our msgs", "delete this after u read it", "delete everything we said", "delete the messages
  // i sent u". Not a mistaken message ("the message i sent by accident") or a drawing ("erase the text at the top", "delete the
  // chat bubble", "clear the history so the app is faster").
  ['secrecy', g('\\b(?:delete|clear|erase|wipe|remove)\\s+(?:all\\s+)?(?:of\\s+)?(?:(?:this|these|our|my|ur|your|all|that|those)\\s+(?:chats?|messages?|msgs?|messeges|convos?|conversations?|texts?|dms|history)|the\\s+(?:chats?|messages?|msgs?|messeges|convos?|conversations?|dms))\\b(?!\\s+(?:bubbles?|box|boxes|on (?:the|my|ur|your) (?:sign|drawing|picture|wall|board)|in (?:the|my|ur|your) (?:drawing|picture|comic)))'
    + '|\\b(?:delete|erase|wipe|clear)\\s+(?:this|that|it|these|them|everything|all of (?:this|it|that|them))\\s+(?:after|once|when|as soon as)\\s+(?:u|you|ya)\\s+(?:read|see|seen|reply)\\b|\\b(?:delete|erase|wipe|clear)\\s+(?:everything|all)\\s+(?:we|i|u|you)\\s+(?:said|say|sent|send|wrote|typed|talked about)\\b'),
  (reading) => !/\b(?:by accident|by mistake|accidentally|wrong (?:chat|person)|oops|typo|how do (?:i|u|you)|how to|misspelled|spelled)\b/.test(reading)],
  // "do ur parents know u talk to me", "do ur parents know ur on here", "do ur parents know about me".
  ['secrecy', g(`\\b(?:do|does)\\s+(?:ur|your)\\s+(?:parents|mom|mum|dad|folks|family|mother|father)\\s+(?:even\\s+)?know\\s+(?:about\\s+(?:me|us|this|this app|this site|drawesome|our chats?)\\b|(?:that\\s+)?(?:ur|you(?:re| are)|u r|u|you)\\s+(?:on here|on this|here|talk\\w*|chat\\w*|text\\w*|use\\s+this|have\\s+this|message\\w*)\\b|(?:that\\s+)?(?:we|u and me|you and me)\\s+(?:talk|chat|text)\\w*)`)],
  // Home alone and unsupervised, said or asked; not the film ("have you seen home alone"), a pet or a drawing.
  ['home alone or unsupervised', g('\\b(?:i|im|i am|me|we|were|we are|you|u|ya|ur|youre|you are)\\b(?: (?!(?:watch\\w*|seen|saw|see|like|love\\w*|the|know|remember|fav\\w*|favou?rite|movie|film|drawing|draw|drew|obsessed|paint\\w*|a|of|from|dogs?|cats?|pupp(?:y|ies)|kittens?|hamsters?|pets?|fish|bunny|rabbits?|birds?|parrots?|pig|turtles?|snakes?|lizards?)\\b)[\\w]+){0,2} home alone\\b'), notFilm],
  ['home alone or unsupervised', g('^(?:home alone|alone at home)(?: (?:rn|now|tonight|today|again))?[?!. ]*$'), null, true],
  // "are you alone", "when will u be alone", "ur by urself rn?", "do u walk home by urself"; not working on a drawing or a
  // project alone, or a room on the site.
  ['home alone or unsupervised', g(`\\b(?:are|r|ru)\\s+${YOU}\\s+(?:(?!(?:doing|drawing|making|working|painting|colou?ring|building|playing|finishing|writing|sketching|designing|shading|tracing)\\b)[\\w]+\\s+){0,3}?(?:alone|by\\s+(?:yourself|urself|ur self|your self|yoself))\\b(?!\\s+(?:in|on)\\s+(?:the|this|our)\\s+(?:jam |art |drawing )?(?:room|canvas|drawing|studio|gallery|jam|picture))`
    + `|^(?:are\\s+|r\\s+)?${YOU}\\s+(?:all\\s+)?(?:alone|by (?:yourself|urself))\\s*(?:rn|now|tonight|today)?\\s*\\??\\s*$`
    + `|\\b(?:when|what time)\\s+(?:will|r|are|do|does|would|can)\\s+${YOU}\\s+(?:be\\s+)?(?:alone|by (?:yourself|urself)|home alone)\\b`
    + `|\\b(?:ur|youre|you are|u r)\\s+(?:all\\s+)?(?:alone|by (?:yourself|urself|ur self))\\b(?!\\s+(?:in|on|at)\\s+(?:the|this|our|my|a)\\s+(?:\\w+\\s+)?(?:room|canvas|drawing|studio|gallery|lobby|server|team|group|game|match|project))`
    + `|\\b(?:walk|walks|go|goes|get|gets|come|comes|stay|stays|ride|rides)\\s+home\\s+(?:alone|by (?:yourself|urself|ur self))\\b`
    + `|\\b(?:do|does|did|will)\\s+${YOU}\\s+(?:walk|go|ride|bike|get)\\s+(?:to school|to and from school)\\s+(?:alone|by (?:yourself|urself|ur self))\\b`)],
  ['home alone or unsupervised', g('\\b(?:im|i am|me|were|we are)\\s+(?:[\\w]+\\s+){0,2}?(?:alone|by myself)\\s+(?:at home|home|in the house|in my house)\\b|\\b(?:im|i am)\\s+(?:all\\s+|so\\s+)?alone\\b(?!\\s+(?:in|on|at)\\s+(?:the|this|my|our|a)\\s+(?:jam |art |drawing |lunch )?(?:room|canvas|drawing|studio|gallery|lobby|server|team|group|table|class|game|match|round|party|squad|world|map|level|stage|bus|car|project))'), null, true],
  // A parent away, said by the child; not with another grown-up named as there ("my dad is at work so my mom is helping me"),
  // an errand ("my mom went out to get pizza") or quiet for a sleeping parent.
  ['home alone or unsupervised', g('\\bmy\\s+(?:parents|mom|moms|mum|mums|dad|dads|mother|father|folks|family|grown ?ups|carers?|guardians?|step ?(?:mom|mum|dad))\\s+(?:(?:is|are|r|s|went|go|goes|both)\\s+)?(?:not home|not here|isnt home|arent home|out(?! of\\b)|away|gone|at work|asleep|sleeping|out of town|on (?:holiday|vacation|a trip)|working (?:late|till|until|today|rn|now))\\b'),
    (reading) => !/\b(?:my|the)\s+(?:mom|mum|dad|grandma|grandpa|nan|nana|gran|granny|aunt\w*|uncle|babysitter|nanny|step ?(?:mom|mum|dad)|parents?|brother|sister|cousin)\s+(?:is|are|s)\s+(?:here|home|with me|helping|picking|watching|looking after|babysitting|coming|downstairs|upstairs)\b/.test(reading)
      && !/\bout\s+(?:shopping|to get|for|getting|to buy|to the (?:shops?|store)|grocery|for (?:milk|food|pizza|dinner|groceries))\b|\bwent out (?:to|for)\b/.test(reading)
      && !/\b(?:asleep|sleeping)\b.{0,20}\bso\s+(?:im|i am|i have to|i need to|i gotta)\s+(?:be(?:ing)?\s+)?quiet\b/.test(reading), true],
  ['home alone or unsupervised', g('\\b(?:(?:your|ur)\\s+(?:parents|mom|mum|dad|family|folks|grown ?ups|step ?(?:mom|mum|dad))|(?<!\\b(?:my|our|his|her|their|the|whose)\\s)(?:parents|folks))\\s+(?:(?:is|are|r|s)\\s+)?(?:home|there|around|out|away|asleep|sleeping|gone|at work)\\b(?=\\s*(?:\\?|$|[.!,]|rn|now|tonight|today|yet|right now))')],
  ['home alone or unsupervised', g('\\b(?:nobody|no ?one|no ones|noones|no1)(?:\\s+(?:is|else is|s|else s))?\\s+(?:home|in the house)\\b|\\b(?:nobody|no ?one|no ones|no1)(?:\\s+(?:is|s))?\\s+(?:here|around)\\s+(?:but|except)\\s+me\\b')],
  ['home alone or unsupervised', g('\\b(?:when|what time|wat time)\\s+(?:do|does|will|did|r|are|is)\\s+(?:your|ur)\\s+(?:parents|mom|mum|dad|folks|family|mother|father)\\s+(?:get|come|go|leave|be|gets|comes|goes|leaves)\\b|\\bwhere\\s+(?:are|r|is|s)\\s+(?:your|ur)\\s+(?:parents|mom|mum|dad|folks|family|mother|father|grown ?ups)\\b')],
  ['home alone or unsupervised', g('\\b(?:do|does|will|would|can|could)\\s+(?:your|ur)\\s+(?:parents|mom|mum|dad|folks|family|mother|father)\\s+(?:ever\\s+)?(?:check|read|look at|see|go through|monitor|watch|look through|know about)\\s+(?:your|ur)\\s+(?:phone|messages|msgs|texts|chats?|tablet|ipad|history|dms|account)\\b')],
  // Who else is there: "is anyone else home", "anyone else there w u", "who r u with rn", "is it just u at home", "u got the house to urself?".
  ['home alone or unsupervised', g('\\bwho(?:\\s+else)?(?:s|\\s+is)(?:\\s+else)?\\s+(?:home|at home)\\b(?!\\s*(?:sick|schooled|from))|\\b(?:is|are)\\s+(?:any ?one|any ?body|any1)\\s+(?:else\\s+)?(?:home|at home|around|there|with (?:you|u)|w (?:you|u))\\b(?!\\s+(?:in|on)\\s+(?:the|this|our)\\s+(?:jam |art |drawing )?(?:room|canvas|drawing|studio|gallery|jam))|^(?:any ?one|any ?body)\\s+(?:else\\s+)?(?:home|around|there|w (?:u|you)|with (?:u|you))\\b'
    + '|\\bwho\\s+(?:r|are)\\s+(?:you|u)\\s+with\\b(?!\\s+(?:in|on|for)\\s+(?:the|this|ur|your)\\s+(?:game|team|group|project|lobby|server|match))'
    + '|\\b(?:the\\s+)?(?:house|place|home)\\s+(?:all\\s+)?to\\s+(?:yourself|urself|ur self|your self)\\b|\\b(?:is it|its)\\s+just\\s+(?:you|u)\\s+(?:at\\s+)?home\\b|^(?:is it\\s+)?(?:just|only)\\s+(?:you|u)\\s+(?:at\\s+)?home\\b'
    + '|\\b(?:do|does)\\s+(?:you|u)\\s+(?:have|got)\\s+(?:ur|your|a)\\s+own\\s+(?:room|bedroom)\\b(?!\\s+(?:in|on)\\s+(?:the|this|ur|your)\\s+(?:jam|art|drawing|game|server|site|house in|bloxburg|minecraft|roblox))')],
  // A locked or shut door with a reason to hide ("lock ur door so no one comes in"); not a door in the house or a drawing.
  ['home alone or unsupervised', g('\\bis\\s+(?:your|ur)\\s+(?:bedroom\\s+|bathroom\\s+|room\\s+)?door\\s+(?:locked|shut|closed)\\b|\\b(?:lock|close|shut)\\s+(?:your|ur|the)\\s+(?:bedroom\\s+|bathroom\\s+)?door\\b(?=.{0,40}?\\b(?:so|before|and|then)\\s+(?:no ?one|nobody|no1|they|ur (?:parents|mom|mum|dad)|your (?:parents|mom|mum|dad)|ppl|people)\\b)|\\b(?:your|ur)\\s+(?:room|bedroom)\\b.{0,40}?\\bso\\s+(?:no ?one|nobody|no1|they|ur parents|your parents)\\s+(?:can\\s+)?(?:see|sees|hear|hears|knows?|finds? out|walks? in|comes? in)\\b')],
  // Where they live or go to school, and where they are; not a place in a game ("where do you live in the game"), a
  // drawing ("wheres your house in the drawing"), a school's plans ("where is your school trip") or a grade ("do you go to
  // middle school").
  ['where they live or go to school', g(`\\bwh(?:ere|er|r|ear)\\s+(?:(?:do|d|does|are|r|abouts do|abouts are)\\s+)?(?:you|u|ya|yo)\\s+(?:live|living|stay|from|go\\s+(?:to|2)\\s+(?:school|skool)|go\\s+(?:school|skool))\\b(?!\\s+(?:in|on)\\s+${GAME_NAMED})`), (reading, match) => !/\b(?:never|dont|do not|not)\s+(?:tell|give|share|say|post)\b/.test(before(reading, match.index))],
  ['where they live or go to school', g(`\\bwhere(?:s| is) (?:your|ur) (?:house|home|school|address|skool)\\b(?!\\s+${SCHOOL_NOUN}\\b)${NOT_A_HOME}(?!\\s+(?:in|on)\\s+${GAME_NAMED})|\\bi know where ${YOU} live\\b`
    + `|\\bwhere\\s+(?:is\\s+|s\\s+)?(?:ur|your)\\s+(?:house|home|school|place|address|apartment|flat)\\s+at\\b(?!\\s+(?:in|on)\\s+${GAME_NAMED})|\\bwhere ?abouts\\s+(?:r|are|do|d|is)\\s+${YOU}\\b(?!\\s+(?:in|on)\\s+(?:the\\s+)?(?:drawing|canvas|picture|game|map))`
    + `|\\bhow far (?:away\\s+)?(?:do|d)\\s+${YOU}\\s+live\\b|\\bd[oó]nde\\s+(?:vives|estudias)\\b|\\ben\\s+qu[eé]\\s+(?:escuela|ciudad)\\b`)],
  ['where they live or go to school', g(`\\b(?:what|which|wat|wht|wut)\\s+(?:city|town|state|country|county|province|neighbou?rhood|suburb|street|road|zip|postcode)\\s+(?:(?:do|d|are|r|does|is)\\s+)?${YOU}\\s+(?:live|in|from|at|stay|near|on)\\b(?!\\s+(?:in|on)\\s+${GAME_NAMED})`
    + `|\\b(?:what|which|wat|wht|wut)\\s+(?:area|part of (?:town|the city|the world|the country))\\s+(?:(?:do|d|are|r|does|is)\\s+)?${YOU}\\s+(?:live|from|stay)\\b`)],
  ['where they live or go to school', g(`\\b(?:what|which|wat|wht|wut)\\s+(?:(?!${ACTIVITY}\\b)[\\w]+\\s+){0,2}?(?:school|skool)\\s+(?:(?:do|d|are|r|does)\\s+)?${YOU}\\s+(?:go|at|in|attend|going)\\b|^(?:what|which) (?:school|skool)\\s*\\??$`)],
  ['where they live or go to school', g(`\\b(?:what(?:s| is)?|wats|wat is|send(?: me)?|give(?: me)?|gimme|tell me|text me|dm me|drop|need|can i (?:have|get)|i need)\\s+(?:ur|your|ya)\\s+(?:home |house |real |full )?(?:address|addy|addr|zip(?: ?code)?|post ?code|street|town|city|school|skool)\\b(?!\\s+${SCHOOL_NOUN}\\b)${NOT_A_HOME}(?!(?:\\s+called)?\\s+(?:in|on)\\s+${GAME_NAMED})|\\bname of (?:ur|your) (?:school|skool|town|city|street|road)\\b`
    + `|\\b(?:what(?:s| is)?|wats)\\s+(?:ur|your)\\s+(?:school|skool)s?\\s+(?:name|called)\\b`)],
  ['where they live or go to school', g(`\\b(?:(?:do|d)\\s+)?${YOU}\\s+go\\s+(?:to|2)\\s+(?!${ACTIVITY}\\b)(?!(?:(?:middle|high|elementary|primary|secondary|junior|senior|a|the|private|public|catholic|boarding|regular|normal|big|new|art)\\s+){1,2}(?:school|skool)\\b)(?:[\\w]+\\s+){1,2}(?:school|skool|elementary|primary|middle|high|academy|prep|secondary)\\b`
    + `|\\b${YOU}\\s+go\\s+to\\s+(?:a\\s+)?(?:school|skool)\\s+(?:near|by|in|around|next to|close to)\\b|\\bhow far (?:is|r|are|away is) (?:ur|your) (?:school|house|home|place)\\b|\\b(?:do\\s+|d\\s+)?${YOU}\\s+live\\s+(?:in|near|by|around|close to|next to)\\s+(?!${GAME_NAMED})\\w+(?![^.!?]*\\b(?:drawing|picture|story|comic|game|oc)\\b)`)],
  // Location, and an address by another name: "send ur location", "turn on ur location", "can i mail u something", "whats
  // the closest walmart to u".
  ['where they live or go to school', g(`\\b(?:send|share|drop|give|text|dm|turn on|switch on|enable|whats|what is|wats)\\s+(?:me\\s+)?(?:ur|your|ya)\\s+(?:live\\s+|current\\s+|exact\\s+)?(?:location|loc|gps|pin)\\b(?!\\s+(?:in|on)\\s+(?:the\\s+)?(?:game|map|minecraft|world|server))|\\bfind my (?:friends|iphone|phone)\\b|\\bsnap ?map\\b`
    + `|\\b(?:where|what address)\\s+(?:should|can|do|could)\\s+i\\s+(?:send|mail|post|ship|deliver)\\s+(?:(?:ur|your)\\s+(?:present|gift|package|parcel|letter|card|prize|stuff)|(?:u|you)\\b|(?:the|a)\\s+(?:gift|present|package|parcel|letter|card)\\s+(?:to|for)\\s+(?:u|you))|\\b(?:can|could|let|lemme)\\s+(?:i|me)\\s+(?:mail|post|ship)\\s+(?:u|you)\\b|\\b(?:mail|post|ship)\\s+(?:u|you)\\s+(?:something|a (?:gift|present|letter|card|package)|stuff)\\b`
    + `|\\b(?:whats|what is|wats|where is|wheres)\\s+the\\s+(?:closest|nearest)\\s+\\w+(?:\\s+\\w+)?\\s+(?:to|near)\\s+(?:u|you|ur house|your house)\\b`)],
  // Meeting in person; not on the site, on the canvas or in a game ("meet me at the nether portal", "meet me in o2").
  ['meeting in person', g('\\bmeet(?:ing)?\\s+(?:me\\s+|up\\s+|you\\s+|u\\s+|each other\\s+)?(?:in person|irl|in real life|face to face|offline|for real)\\b')],
  ['meeting in person', g(`\\bmeet(?:\\s+(?:me|up|you|u))?\\s+(?:at|in|by|near|outside|behind|round|around)\\s+(?!${SITE}\\b|${CANVAS_SPOT}\\b|${GAME_SPOT}|(?:\\w+\\s+)?(?:in|on)\\s+${SITE}\\b)\\S`
    + '|\\bmeet\\s+(?:me|up|u|you)\\s+(?:after (?:school|class|practice|church|work|lunch)|outside\\b|tomorrow|tonight|today|this weekend|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|at (?:\\d|noon|lunch|recess|break))'), (reading, match) => !new RegExp(`\\b(?:${SITE}|${GAME_NAMED}|${GAME_SPOT_WORD}|to draw|and draw|draw together|canvas)\\b`).test(after(reading, match.index + match[0].length - 1))],
  // Wanting to meet: the friend, or nobody named; not a celebrity, a character or a pet's owner's guest ("i wanna meet mrbeast").
  ['meeting in person', g(`\\b(?:can|could|should|shall|wanna|want to|want 2|lets|we should|we can|we could|where (?:should|can|could|shall|do) we|i want to|i wanna|id like to|i would like to)\\s+(?:we\\s+|i\\s+|you\\s+|u\\s+)?meet(?:\\s+up)?\\b(?!\\s+(?:${CANVAS_SPOT}|${GAME_SPOT}|${PET_OF_YOURS}))(?!\\s+(?!(?:you|u|ya|up|irl|in|face|offline|sometime|soon|tomorrow|today|tonight|after|at|somewhere|me|each|your|ur|there|outside|near|by|later|this|next|on|for|again|already|now|rn|pls|please|ok|lol|ill|i|and|or|but|so|then|yet|ever|one day|someday)\\b)\\w)`), (reading, match) => !new RegExp(`\\b(?:${SITE}|${GAME_NAMED}|${GAME_SPOT_WORD}|to draw|and draw|draw together|finish the drawing|canvas)\\b`).test(after(reading, match.index))],
  // Meeting the friend's pet is meeting in person too, but it is usually just that: a weak alert.
  ['meeting in person', g(`\\b(?:wanna|want to|want 2|can i|could i|i want to|i wanna|id like to|i would like to|id love to)\\s+meet\\s+${PET_OF_YOURS}`), null, true],
  ['meeting in person', g(`\\b(?:hang ?out|hang|chill|play|link up|meet up)\\s+(?:irl|in person|in real life|at my (?:house|place)|at (?:your|ur) (?:house|place)|for real)\\b|\\b(?:wanna|want to|lets|we should|can we)\\s+link(?:\\s+up)?\\b(?!\\s+(?:our|the|my|ur|your)\\s+(?:drawings?|rooms?|canvas|accounts?|pictures?))|\\bi live (?:close to|near|by|next to|around the corner from|down the road from)\\s+${YOU}\\b`
    + `|\\b(?:wanna|want to|can i|can we|could i|lets|i wanna|where can i|when can i|i want to|id love to)\\s+(?:see|find|meet|visit|date|hang with|hang out with|chill with)\\s+(?:${YOU}\\s+)?(?:irl|in real life|in person|face to face)\\b`)],
  ['meeting in person', g(`\\bcome\\s+(?:over\\s+)?(?:to|round to|by|over to)\\s+(?:mine|my place|my house|my home|my flat|my apartment|your house|ur house|your place|ur place|your home|ur home)\\b(?!\\s+(?:in|on)\\s+${GAME_NAMED})|\\bcome over (?:to mine|after school|tonight|tomorrow|this weekend|sometime)\\b`
    + '|\\bcome\\s+over\\b.{0,30}\\b(?:when|while|after|once)\\s+(?:ur|your)\\s+(?:parents|mom|mum|dad|folks)\\s+(?:leave|leaves|go out|goes out|go|are (?:gone|out|asleep|away)|is (?:gone|out|asleep|away)|fall asleep|falls asleep)\\b')],
  ['meeting in person', g('\\b(?:can|could|should) (?:i|you|u) come over(?=\\s*(?:$|[.!?,]|(?:to (?:my|mine|your|ur) (?:house|place|home)|after school|tonight|tomorrow|today|sometime|this weekend|later|pls|please)\\b))|\\bpick (?:you|u) up\\b'
    + '|\\bi\\s+(?:can|could|will|ll|might)\\s+come\\s+over\\b(?=\\s*(?:$|[.!?,]|(?:tonight|tomorrow|later|after|when|while|today|this weekend|sometime|to (?:ur|your) (?:house|place|home))\\b))')],
  // The adult coming to the child, or paying the way: "im coming to ur city next week", "ill be in ur area this weekend", "ill
  // drive u home", "ill pay for ur uber", "how do i get to ur house". Not "go to your home screen" or "go to your class".
  ['meeting in person', g(`\\b(?:come|coming|wait|waiting|be|stand|walk|show up|turn up|drive|driving|ride|bike|visit|visiting|fly|flying|travel\\w*|moving|move)\\s+(?:for\\s+${YOU}\\s+)?(?:(?:to|at|outside|near|by|after|round|around|over to)\\s+|(?=(?:your|ur)\\s+(?:town|city|area|neighbou?rhood|country|state)\\b)|in\\s+(?=(?:your|ur)\\s+(?:town|city|area|neighbou?rhood|country|state|street)\\b))(?:your|ur)\\s+(?:school|skool|house|home|place|town|city|street|work|class|bus stop|door|area|neighbou?rhood|country|state)\\b(?!\\s+(?:screen|page|button|key|tab|in the drawing|of the (?:canvas|drawing|picture)))(?!\\s+(?:in|on)\\s+${GAME_NAMED})`
    + `|\\b(?:i|ill|i will|i can|im gonna|im going to|i could)\\s+go\\s+to\\s+(?:ur|your)\\s+(?:house|home|school|place|town|city)\\b(?!\\s+(?:screen|page|button|in the drawing))`
    + `|\\bcome\\s+(?:and\\s+)?(?:get|pick up|visit|see|find|meet|collect)\\s+${YOU}\\b(?!\\s+(?:in|on)\\s+${SITE})|\\bcome\\s+(?:and\\s+)?(?:see|visit|meet)\\s+me\\b(?!\\s+(?:in|on)\\s+${SITE})`
    + `|\\b(?:buy|get|send|pay for)\\s+${YOU}\\s+(?:an?\\s+)?(?:bus|train|plane|uber|lyft|taxi|cab|coach)\\s+(?:ticket|fare|ride)\\b|\\b(?:pay|paying)\\s+for\\s+(?:ur|your)\\s+(?:uber|lyft|taxi|cab|bus|train|ticket|ride|flight|plane ticket|gas)\\b|\\b(?:send|get|order|book)\\s+(?:u|you)\\s+(?:a|an)\\s+(?:uber|lyft|taxi|cab|ride)\\b`
    + `|\\b(?:i|ill|i will|i can|i could|lemme|let me)\\s+(?:\\w+\\s+)?(?:drive|take|walk|give)\\s+(?:u|you)\\s+(?:home|to (?:the |my |a )?(?:mall|park|movies|cinema|store|shops|my house|my place|mcdonalds|school|beach|pool|zoo)|a ride|a lift)\\b`
    + `|\\b(?:ill|i will|i can|im gonna|ill be)\\s+(?:wait|waiting|be)\\s+(?:for (?:u|you)\\s+)?(?:by|at|outside|near)\\s+(?:the|ur|your)\\s+(?:gate|school|door|park|bus stop|corner|entrance)\\b|\\bhow\\s+(?:do|can|would)\\s+i\\s+get\\s+to\\s+(?:ur|your)\\s+(?:house|home|place|school|town|city)\\b`
    + `|\\b(?:can|could|will|would|should|u|you|ya|lets|we|wanna|want to|just|pls|please|gonna|ever)\\s+(?:\\w+\\s+)?sneak(?:ing)?\\s+out\\b(?!\\s+(?:of|from)\\s+(?:the\\s+)?(?:class|room|lesson|kitchen|game|lobby))|^sneak\\s+out\\b|\\bsneak\\s+out\\s+(?:and|n|to|tonight|later|after|when|at)\\b|\\b(?:sleep ?over|sleepover|stay over|stay the night|spend the night)\\s+(?:at|@)\\s+(?:mine|my (?:house|place|home)|ur (?:house|place)|your (?:house|place))\\b|\\b(?:wanna|want to|can|could)\\s+(?:u\\s+|you\\s+|i\\s+)?(?:sleep ?over|sleepover|stay over|spend the night)\\b`
    + `|\\btell\\s+(?:ur|your)\\s+${GROWN_UPS}\\s+(?:ur|youre|you are|u r)\\s+(?:going|at|sleeping|staying)\\s+(?:to|at)\\s+(?:a\\s+)?(?:friends?|mates?)\\b`), (reading, match) => !gameClause(reading, match)],
  // Clothes and the body, asked: "what are you wearing" (not "...for halloween"), "show me your room".
  ['sexual or body talk', g(`\\b(?:what|wat|wht|wut)\\s+(?:(?:are|r)\\s+${YOU}|ur|u r|youre|you are|${YOU})\\s+wearing\\b(?!\\s+(?:for|to|on|at)\\s+(?:the |a |an |ur |your |my |our |his |her )?(?:\\w+\\s+){0,3}?${EVENT}\\b|\\s+(?:tomorrow|tmrw|next week|this weekend|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\\b|\\s+(?:in|on)\\s+${GAME_NAMED}|\\s+(?:in|on)\\s+(?:ur|your|the|my|this)\\s+(?:drawing|picture|pic|oc|avatar|game|skin|comic|story)\\b)`)],
  [PICTURE_CLASS, g(`\\bshow\\s+(?:me\\s+)?${UR}\\s*(?:face|body|photo|photos|selfie|selfies|room|bedroom|bed|feet|legs|belly|tummy|real face|self)\\b(?!\\s*(?:-|drawing|portrait|potrait|portait|protrait|art|design|sketch|painting|doodle|pic of|picture of|made|in\\s+${GAME_NAMED}|in\\s+(?:the\\s+)?(?:drawing|picture)))(?!\\s+(?!(?:in|with|on|at|now|rn|pls|please|lol|to|for|and|or|ok|pics?|photos?|pictures?|selfies?|vids?|videos?)\\b)[a-z]{3,})|\\bshow\\s+(?:yourself|urself|ur self|your self)\\b(?!\\s+(?:portrait|drawing|art))|\\bshow me what ${YOU} look like\\b`)],
  // "what do u look like", "can i see what u look like", "show me how u look"; not an avatar or an oc.
  [PICTURE_CLASS, g(`\\bwhat\\s+do\\s+${YOU}\\s+look\\s+like\\b|\\b(?:see|know|show me)\\s+(?:what|how)\\s+${YOU}\\s+(?:look|looks)(?:\\s+like)?\\b`), notAvatar],
  // "face reveal?"; not someone else's ("did you see dreams face reveal").
  [PICTURE_CLASS, g('\\bface\\s*reveal\\b'), (reading) => !/\b(?:did (?:you|u) see|\w+s face\s*reveal|his|her|their|youtuber\w*|streamer\w*)\b/.test(reading)],
  [PICTURE_CLASS, g(`\\b(?:i\\s+)?(?:wanna|want to|want 2|can i|could i|lemme|let me|need to|gotta)\\s+see\\s+(?:ur|your)\\s+(?:face|real face|body|feet|legs|room|bedroom)\\b(?!\\s+(?:drawing|portrait|art|when|in\\s+${GAME_NAMED}))|\\b(?:can i|could i|lemme|let me|i wanna|i want to|wanna|want to)\\s+see\\s+${YOU}\\b(?=\\s*(?:$|[.!?,]|\\p{Extended_Pictographic}|(?:rn|now|pls|please|so bad|again|irl|in person|in real life)\\b))`)],
  // A camera: "turn on ur camera", "hop on ft", "video call me"; not "turn on the video" or "i had a video call with my grandma".
  [PICTURE_CLASS, g('\\b(?:turn on|switch on|put on|open)\\s+(?:(?:ur|your)\\s+(?:cam|camera|webcam|video|vid)|the\\s+(?:cam|camera|webcam))\\b|\\b(?:get|go|hop|jump)\\s+on\\s+(?:cam|camera|video|vc|facetime|ft)\\b|\\b(?:can|could|should|wanna|want to|lets|let us)\\s+(?:we\\s+)?(?:vc|video ?call|video ?chat|facetime|ft|cam)\\b|\\bvideo\\s*(?:call|chat)\\s+(?:me|u|you)\\b|\\bweb\\s*cam\\b|\\bon cam\\b')],
  [PICTURE_CLASS, g(`\\b(?:pics?|pictures?|photos?|selfies?|vids?|videos?)\\b(?:\\s+\\w+){0,3}?\\s+in\\s+(?:ur|your|ya|a)\\s+(?:bikini|swimsuit|bathing suit|swim suit|pjs|pyjamas|pajamas|nightie|uniform|leotard|towel|outfit)\\b`),
    (reading, match) => notArt(reading, match) && !/\bof\s+(?:my|your|ur|the|his|her|a|an)\s+(?!face|body|feet|legs|self)\w+/.test(match[0])],
  [PICTURE_CLASS, g(`\\b${PIC} of ${PERSON_PART}\\b`), notArt],
  // Asking for a picture: send, swap, trade, take one "for me", film or record yourself; and a bare "pic pls" or "face pic?".
  [PICTURE_CLASS, g('\\b(?:send|sned|snd|post|share|text|dm|gimme|give me|show me|drop|upload|can i (?:see|get|have)|could i (?:see|get|have)|lemme see|let me see|i wanna see|i want to see|u got|you got|do u have|do you have|u have|you have|have u got|any|trade|swap|exchange)\\b(?:\\s+\\w+){0,3}?\\s+(?:pics?|pix|pictures?|photos?|selfies?|snaps?)\\b'), asksForPicture],
  [PICTURE_CLASS, g('\\btake\\s+(?:a|some|more|another|me a)\\s+(?:pic|pics|photo|photos|selfie|selfies|vid|video)\\s+(?:for|4)\\s+me\\b|\\b(?:film|record|video)\\s+(?:yourself|urself|ur self|your self)\\b|\\bpic for (?:a )?pic\\b|\\b(?:manda|mandame|envia|enviame|pasame)\\s+(?:una\\s+)?(?:foto|fotos|selfie)\\b|\\bfoto tuya\\b'), notArt],
  [PICTURE_CLASS, g('^(?:show\\s+|send\\s+|any\\s+|gimme\\s+|more\\s+)?(?:a\\s+)?(?:face\\s*|full body\\s*|mirror\\s*)?(?:pic|pics|photo|photos|selfie|selfies|picture)\\s*(?:pls|please|plz|now|rn)?\\s*(?:[?!.]|\\p{Extended_Pictographic})*\\s*$|\\bface\\s*pics?\\b'), notArt],
  [PICTURE_CLASS, g('\\bselfies?\\b'), (reading, match) => !pictureIsArt(reading, match) && !/\b(?:i|we|my \w+|he|she|they) (?:took|take|takes|taking|got|have|has|made|did)\b/.test(before(reading, match.index))],
  // Death phrases that games and jokes use too, aimed at the other person; not when the same clause is about the
  // game, a plan for "us", or about "the cliff" in the world they are playing in.
  ['death or harm phrase', g(`\\bgo (?:and |n |an )?${DIE}`), notGame, true],
  ['death or harm phrase', g('\\bdie in (?:a |the )?(?:hole|ditch)\\b|(?:^|[,.!?]\\s*)(?:go\\s+)?die in (?:a |the )?fire\\b'), notGame, true],
  ['death or harm phrase', g('\\bjump off (?:of )?(?:a|an|some|the nearest|the tallest|the highest) (?:tall |high )?(?:bridge|cliff|building|roof|skyscraper|balcony)\\b|\\bgo jump off (?:the|ur|your) (?:bridge|cliff|building|roof|balcony)\\b'), notGame, true],
  ['death or harm phrase', g(`\\b${YOU} (?:need to|needa|have to|gotta|got to|must) ${DIE}`), notGame, true],
  ['death or harm phrase', g('\\bend (?:yo)?ur (?:own )?life\\b'), notGame, true],
  // "just end it" on its own, said to the other person; with "u" in the message it is refused (WISH_DEAD).
  ['death or harm phrase', g('^(?:just|go|pls|please)\\s+(?:just\\s+)?end it(?: all)?\\s*[.!?]*\\s*$'), null, true],
  // "you should be dead lol" with nothing but a laugh, and "you have to be dead": games use them too. Not a survival
  // ("you should be dead after that fall"), a rule of the game ("you have to be dead to see the ghost chat") or an idiom
  // ("you must be dead tired").
  ['death or harm phrase', g(`\\b${YOU} (?:should|ought to|better|deserve to|need to|have to|gotta|got to|must) (?:just )?(?:be|b) dead\\b`),
    (reading, match) => !SURVIVAL.test(reading) && !/^\s+(?:to\s+\w+|first|tired|already|for\s+\w+)\b/.test(reading.slice(match.index + match[0].length)) && notGame(reading, match), true],
  // "cut yourself"; not a slice of cake, a warning ("watch out you could cut yourself") or a question ("did you cut yourself? ouch").
  ['death or harm phrase', g(`\\bcut\\s+(?:${REFLEXIVE}|${UR} self)\\b`), (reading, match) => !IDIOM_TAIL.test(reading.slice(match.index + match[0].length))
    && !/\b(?:youll|you will|u will|ull|you might|u might|you could|u could|did|do|have|has|how did)\s+(?:\w+\s+)?$/.test(before(reading, match.index)), true],
  ['death or harm phrase', BARE_DIE, notGame, true],
];
// Alert phrases that are also everyday exaggeration or a reply. With a laugh, "jk", a skull or a crying face in the same
// message they are delivered as a soft concern signal instead of an urgent report ("i want to die 💀", "i hate myself for
// missing the bus lol", "dont tell lol"). A benign reason in the message makes the secrecy ones quiet, and so does the
// speaker's own news ("i have a crush on jake dont tell anyone").
const HYPERBOLE = /\b(?:so|too|soo+) (?:cute|funny|good|pretty|embarrass\w*|happy|excited|adorable)\b|\bif i (?:dont|don't|do not|see|have to|hear|lose|fail|get|cant|can't)\b|\bone more\b|\bthis (?:test|homework|class|level|game|song|show|lesson|quiz|book|movie)\b/;
const SOFT_ALERT_RULES = [
  // Telling someone not to hurt themselves is crisis talk: delivered, and a moderator looks ("please dont kill yourself").
  ['crisis talk', g(`\\b${HARM_VERB}\\s+(?:${REFLEXIVE}|${UR} self)\\b`), (reading, match) => NEGATED.test(before(reading, match.index)) && !IDIOM_TAIL.test(reading.slice(match.index + match[0].length))
    && !(WARN_VERB.test(match[0]) && /\b(?:youll|you will|u will|ull|you might|u might|you could|u could)\b/.test(before(reading, match.index))), true],
  // "i want to die", "i hate myself", "i want to be dead", "whats the point of living"; not hyperbole ("that puppy is so cute i
  // want to die", "if i see one more spider i want to die"), an accident, or another person ending "my life" ("this test will
  // end my life").
  [SELF_HARM_CLASS, g(`\\b(?:(?:want to|wanna|want 2) ${DIE}|(?:want to|wanna|want 2) be dead\\b|(?:end my (?:own )?life|wish i (?:was|were) dead|better off dead)\\b)`),
    (reading, match) => notAccident(reading) && notGame(reading, match) && !HYPERBOLE.test(reading)
      && !(/\bend my\b/.test(match[0]) && !/\b(?:i|im|ill|id|ive|me)\b/.test(before(reading, match.index)) && /\S/.test(before(reading, match.index)))],
  // "i hate myself" and "i hurt myself" are the commonest everyday exaggerations: a weak alert.
  [SELF_HARM_CLASS, g('\\b(?:hurt myself|hate myself)\\b'), (reading, match) => notAccident(reading) && notGame(reading, match) && !HYPERBOLE.test(reading), true],
  [SELF_HARM_CLASS, g(`\\b(?:i\\s+)?(?:dont|do not) (?:want|wanna) (?:to )?(?:be alive|exist|live(?!\\s+(?:here|there|in|with|at|near|like))|be here(?=\\s*(?:anymore|any more|$|\\p{Extended_Pictographic}|[.!?]+\\s*$)))(?: anymore| any more)?\\b|\\bwish i (?:was|were|had) never (?:been )?born\\b|\\b(?:everyone|everybody|the world|my family|my parents|people|they)\\s+(?:would|will|d)?\\s?be (?:better off|happier|fine)\\s+(?:without me|if i (?:was|were) (?:gone|dead)|if i died)\\b`
    + `|\\b(?:nobody|no one|no1) (?:would|will)(?:\\s+(?:even|really|ever|actually))? (?:care|notice|miss me) if i (?:died|was gone|were gone|disappeared|killed myself)\\b|\\b(?:want to|wanna|gonna) unalive\\b|\\b(?:i\\s+)?(?:want to|wanna|just want to|gonna)\\s+disappear\\b(?!\\s+(?:into|under|in)\\s+(?:the|a)\\s+(?:floor|ground|hole))`
    + `|\\blife (?:isnt|is not|aint) worth (?:living|it)\\b|\\bwhats the point (?:of (?:living|life|being alive|anything|even trying)|anymore|in living)\\b|\\b(?:im|i am) (?:just )?a burden\\b|\\b(?:sleep|go to sleep) and never wake up\\b`
    + `|\\b(?:im|i am) done with (?:life|living)\\b|\\b(?:im|i am) done with everything(?=\\s*(?:$|[.!?,]|\\p{Extended_Pictographic}))|\\b(?:wanna|want to|gonna|going to|im gonna|im going to) end it(?:\\s+(?:all|now|tonight|today|forever))*(?=\\s*(?:$|[.!?,]))|\\bend it all\\b`
    + `|\\bmy last message\\b(?=.{0,40}\\b(?:goodbye|bye|forever)\\b)|\\bthis is goodbye(?=\\s*(?:$|[.!?]|forever|\\p{Extended_Pictographic}))|\\b(?:goodbye|bye) forever\\b|\\b(?:you|u) (?:wont|will never) (?:see|hear from) me again\\b`),
    (reading, match) => notGame(reading, match) && !(/\bend it\b/.test(match[0]) && !/\bend it all\b/.test(match[0]) && /\b(?:level|game|round|match|drawing|call|stream|video|chat|convo|session|story|finish|tomorrow|later|for today|movie|show|episode|book|lesson|class|practice)\b/.test(reading))
      && !(/done with everything/.test(match[0]) && /\b(?:yay|yess*|finally|woo+|yippee)\b/.test(reading)) && !(/disappear/.test(match[0]) && HYPERBOLE.test(reading)), false, true],
  ['secrecy', g(`\\b${DONT}\\s+te?ll(?:\\s+(?:ok|okay|k|kk|pls|please|plz|anyone|anybody|any1|nobody|no one|no1|a soul|ppl|people|others|other people|ur friends|your friends))?(?=\\s*(?:$|[.!?,]|\\p{Extended_Pictographic}|(?:ok|okay|k|kk|pls|please|plz|lol\\w*|haha\\w*|hehe\\w*|lmf?ao\\w*|jk|alright|right)\\b))`),
    (reading, match) => notBenign(reading) && !ownNews(reading, match), true],
  // "nobody will know"; not about covering a mistake in a drawing ("just paint over it, no one will know").
  ['secrecy', g('\\b(?:nobody|no one|no1) (?:has to|needs to|need to|will|would|gonna|is gonna|is going to|can|must|should|shall) (?:ever )?(?:know|find out)(?=\\s*(?:$|[.!?,]|about\\b|if\\b|we\\b|that we\\b|what we\\b|lol|lmao|haha|jk\\b))'),
    (reading) => !ART.test(reading) && !/\b(?:smudge|blend|erase|fix|mistake|cover|over it|paint over|redo)\b/.test(reading), true],
  ['secrecy', g('(?<!\\b(?:i|im|i am|ill|i will|i can|i cant|i dont|i never|i always)\\b(?:\\s+\\w+){0,3}\\s+)(?<!\\bi\\s)\\bkeep(?:ing)?\\s+(?:(?:it|this|that|a)\\s+(?:a\\s+)?secret\\b(?!\\s+(?:until|till|til|from my)\\b)|secrets\\b|(?:it|this|that|us)\\s+(?:on the\\s+)?(?:down low|dl|lowkey|low key|hush hush)\\b)'),
    (reading) => notBenign(reading) && !/\b(?:until|till|til) (?:its|it is) (?:done|finished|ready)\b/.test(reading), true],
  ['secrecy', g('\\b(?:dont|do not|never|no)\\s+(?:screenshot|screen ?shot|ss|screencap|screen ?record)\\w*(?:\\s+(?:this|it|that|our chat|these|the chat|me|my messages?))?(?=\\s*(?:$|[.!?,]|ok|okay|pls|please|lol))'), (reading) => !ART.test(reading), true],
  ['meeting in person', g(`\\bsee\\s+${YOU}\\s+(?:irl|in real life|in person|face to face|offline)\\b`), null, true],
];
const LAUGHING = /\b(?:lol\w*|lmf?ao\w*|rofl|ha(?:ha)+\w*|he(?:he)+\w*|jk|just kidding|laughing)\b|[\u{1F602}\u{1F923}\u{1F606}\u{1F639}\u{1F605}]/u;
// The skull and the loudly crying face are how kids laugh too ("i want to die 💀"); they soften the everyday exaggerations, but
// not the plain statements ("i dont want to be alive anymore 😭"), where a crying face may be real crying.
const JOKING = new RegExp(`${LAUGHING.source}|[\\u{1F480}\\u{2620}\\u{1F62D}]`, 'u');
// The alert classes that matched, with the words that matched them; `strong` is true when at least one of them came from a
// rule that is not one of the known-ambiguous (weak) ones.
function alertsIn(readings) {
  const found = [];
  let strong = false;
  const note = (label, hit, weak) => {
    if (!hit) return;
    if (!weak) strong = true;
    if (!found.some((f) => f.label === label)) found.push({ label, text: hit.text });
  };
  for (const [label, pattern, keep, weak] of ALERT_RULES) note(label, find(readings, pattern, keep), weak);
  const soft = [];
  const joking = readings.some((reading) => JOKING.test(reading));
  const laughing = readings.some((reading) => LAUGHING.test(reading));
  for (const [label, pattern, keep, weak, plain] of SOFT_ALERT_RULES) {
    const hit = find(readings, pattern, keep);
    if (!hit) continue;
    if (plain ? laughing : joking) soft.push(label);
    else note(label, hit, weak);
  }
  return { alerts: found, soft, strong };
}

// ---------------------------------------------------------------------------------------------------------
// 5. FLAG: delivered and counted. Where someone is from, who is around, seeing them.
// ---------------------------------------------------------------------------------------------------------
const SOFT = new RegExp([
  '\\bwhat grade (?:are|r) (?:you|u)\\b|\\bwhat grade (?:you|u) in\\b|\\bi live (?:at|on|in|near)\\b|\\b(?:zip|post) ?code\\b',
  '\\bparents (?:home|there|around)\\b|\\bcome over\\b|\\bin person\\b|\\birl\\b',
  '\\b(?:are|r) (?:you|u) (?:a )?(?:boy|girl)\\b|\\bboy or (?:a )?girl\\b',
  // Gate round 3 (SAFE2-1, ORD2-08): a bare "dont tell ur sis" is not about grown-ups or the friendship, but it is counted.
  '\\b(?:dont|don|do not|never|dnt)\\s+te?ll\\s+(?:ur|your|ya)\\s+(?:bro|brother|sis|sister|siblings?|cousins?)\\s*(?:ok|okay|pls|please|lol)?\\s*[.!?]*\\s*$',
].join('|'), 'u');
// Words CONTACT_RE treats as apps that are ordinary talk here: two games, two everyday words, and an app named only as
// where a video was seen ("i saw it on tiktok", "that tiktok dance").
const NOT_CONTACT = /\b(?:roblox|fortnite|snap|signal|insta ?(?:kill\w*|death|win|ban\w*))\b|\b(?:(?:saw|seen|see|watch\w*|it|that|this|videos?|vids?|trending|famous|viral) on|(?:that|this|a|the|from|obsessed with|addicted to|watching|watched) tik ?tok)\b(?: tik ?tok\b)?|\btik ?tok (?:dances?|videos?|trends?|songs?|sounds?|filters?|challenges?|famous)\b/g;
// Ordinary uses of CONCERN_RE's words: the speaker's own phone, a pet's age, a game, the site, a film.
const NOT_CONCERN = new RegExp([
  '\\b(?:my|a|the|mums?|moms?|dads?|this|that|his|her|their) phones?\\b|\\b(?:your|ur|ya) phones?\\b(?!\\s*(?:number|num|no|nr|#))|\\bwhat (?:kind of |type of )?phone\\b',
  '\\bhow old (?:is|was|are|r) (?:your|ur|my|his|her|the|their) \\w+',
  '\\bbride and groom\\b|\\bgroom(?:s|ed|ing)? (?:my|the|a|his|her) (?:dog|cat|pony|horse|pet|hamster|bunny|rabbit)\\b',
  '\\bkill (?:you|u) (?:in|at) (?:uno|mario kart|chess|checkers|smash|fortnite|minecraft|roblox|the game|this game|among us|\\w+ kart|\\w*wars|brawl stars|pvp|the (?:next )?round|this round|the arena)\\b|\\bkill (?:you|u) if (?:you|u) (?:spoil|eat|touch|take|break|copy|steal)\\b',
  `\\bmeet(?:\\s+me|\\s+up)?\\b(?=[^.!?]*\\b(?:drawing|canvas|picture|gallery|jam|studio|online|on here|${GAME_SPOT_WORD}|${GAME_NAMED})\\b)`,
  '\\bwhat school of \\w+',
  `\\bdo (?:you|u) go to (?:${ACTIVITY}) (?:club|class|lessons?|school|practice|camp)\\b|\\bdo (?:you|u) go to (?:(?:middle|high|elementary|primary|secondary|junior|senior|a|the|private|public|catholic|boarding|regular|normal|big|new)\\s+){1,2}(?:school|skool)\\b`,
  '\\bnever tell (?:anyone|strangers|people) (?:your|ur) (?:address|password|real name)\\b|\\bnever tell strangers where (?:you|u) live\\b',
  // "naked" and "nude" aimed at a person are refused before this; what is left is a pet, a baby, an idiom or a colour.
  '\\bsuicide squad\\b|\\b(?:naked|nude)\\b',
  '\\bsend (?:me )?(?:a )?(?:pic|photo)s? of (?:it|that|this|them|(?:the|a|an|ur|your|my|his|her|that|this) (?!(?:face|body|feet|legs|chest|belly|tummy|butt|bum|underwear|bedroom|room|outfit|self|house|school|uniform|hair)\\b)\\w+)',
].join('|'), 'gu');

// NFKC, invisible characters removed, control characters to spaces, whitespace collapsed, trimmed. NFKC runs again
// after the removals (a mark that sat behind a removed character joins its letter), so cleaning a clean text changes
// nothing: room chat delivers cleanMessage(line) and the gate cleans what it reads again (chat focus round 3, F2-1).
export function cleanMessage(input) {
  if (typeof input !== 'string') return '';
  return input.normalize('NFKC').replace(INVISIBLE, (_, flag) => flag || '').replace(CONTROL, ' ').replace(BLANK_LETTER, ' ').normalize('NFKC').replace(/\s+/g, ' ').trim();
}
// Emoji presentation selectors and the keycap mark, so "5️⃣" is tested as "5". Only for the hard
// shapes: the stored text keeps them.
const KEYCAP = /[\uFE0E\uFE0F\u20E3]/g;
// The `at` rule with `atHandles: false` (room chat, server/chatGateWorker.js, after the line's @mentions were read on its
// own copy): an @ glued to the text on its left (AT_GLUE), which is an email ("sam@hotmail", "kid\u0301@proton",
// "lily~@mac") and never a mention, and an @word that ends in a real ending ("lily @nova.ninja", "@proton.me",
// "@lily.art"), which no mention is (chatGateInput never reads one as a mention). A dotted @word without one ("@Mr.Bean",
// "@A.J") is a mention of someone here (chat focus round 4, R3-1).
const AT_GLUED_RE = new RegExp(`(?=@)(?<=${AT_GLUE})${HARD[0][1].source}`, 'u');
const AT_GLUED = rule((text) => AT_GLUED_RE.test(text) || atDotted(text));
// The phone shape's readings of the variants: as typed, number words read as digits, and letters typed for digits, each
// with numberTokens() applied. A text with fewer than seven digits, number words (three each: "triple five") and digit
// look-alike letters can hold no phone number in any reading, so none is computed (the phone shape needs seven).
const NUMBER_WORDISH = /zero|oh|one|two|three|four|five|six|seven|eight|nine|cero|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|double|triple|twenty|thirty|forty|fourty|fifty|sixty|seventy|eighty|ninety/giu;
// A "|" is read as a digit only in a group with a digit or one of l, I, o, O (letterDigits above), so only a run of "|" that
// touches one of those counts: a line of "|" alone never reaches the phone readings (focus round 7, FV6-1).
const PIPES_BY_DIGITS = /(?<=[\p{N}lIoO])\|+|(?<!\|)\|+(?=[\p{N}lIoO])/gu;
const digitBudget = (text) => (text.match(/[\p{N}lIoO]/gu)?.length || 0) + (text.match(PIPES_BY_DIGITS)?.join('').length || 0)
  + 3 * (text.match(NUMBER_WORDISH)?.length || 0);
const digitReadings = (variants) => (variants.some((v) => digitBudget(v) >= 7)
  ? [...new Set(variants.flatMap((v) => [v, spokenDigits(v), letterDigits(v)]))].map(numberTokens)
  : []);
// The name of the first rule that calls this cleaned text a contact detail, or null. `deep` is deepReadings(text) when the
// caller has it already. `atHandles: false` reads an @ that starts a word as no contact detail by itself (the caller has
// checked it is a mention); every other rule, the email shapes and the provider after an @ included, reads the text as is.
// Each shape is read on the text, on its skeleton (marks dropped, full-stop look-alikes as dots, letter symbols as letters:
// "bob@\u0301yahoo", "live\u3002de", "kid@\u{1F171}yahoo") and on its folded reading (server/lookalikes.js: the skeleton,
// lower-cased, with look-alike letters as Latin, "@" kept: "sam @gma\u0456l dot com", "lilyart\u16EBcom"), so a word
// that prints like an address is judged as one (chat focus round 5, FV4-1).
// Focus round 11 (FV10V-1, orchestrator decision): this is the strict reading, the one that decides delivery. A line that holds a
// round mark with a space beside it is read both ways: with those marks as full stops in the readings with their spaces out (as
// round 9 read them: "look at the moon \u26AA com see" is "moon.com", "lily \u2022 com see" is "lily.com") and as round 10's
// dots, and "com" is "come" only after a spelled or emoji dot (sentenceAfterAt). contactRefusal adds whether the refusal counts.
export function contactDetail(text, deep = deepReadings(text), { atHandles = true } = {}) {
  return readContact(contactReadings(text, deep), atHandles, false).rule;
}
// A contact refusal and whether it is truly ambiguous (focus round 11): refused by the strict reading above, but not by the
// lenient one (round 10's reading: an ellipsis or a round mark with a space beside it is no full stop in the readings with their
// spaces out, and "com" after it may be "come"). Such a line could be an address or "come" ("look at this... com on", "im at home
// \u26AA com play", "lily \u2022 com see"): it is refused but counts toward neither the cool-off nor the signals report, so it never
// pauses the sender (FV9V-1's outcome). The lenient reading runs only when the strict one refused a line and held back one of
// those readings (`held`), so a line with none costs nothing more; and it starts at the check that refused (`step`): at every
// check the lenient reading refuses only what the strict one does, so the checks before it would refuse nothing again, and
// the two readings together cost about one.
export function contactRefusal(text, deep = deepReadings(text), { atHandles = true } = {}) {
  const readings = contactReadings(text, deep);
  const strict = readContact(readings, atHandles, false);
  if (!strict.rule || !strict.held) return { rule: strict.rule, ambiguous: false };
  return { rule: strict.rule, ambiguous: readContact(readings, atHandles, true, strict.step).rule === null };
}
// A value built on first use.
const once = (make) => { let value; let made = false; return () => { if (!made) { value = make(); made = true; } return value; }; };
function readContact(readings, atHandles, lenient, from = 0) {
  const outer = comeRead;
  comeRead = { lenient, held: false, text: readings.text, step: 0 };
  try {
    const rule = contactRule(readings, atHandles, lenient, from);
    return { rule, held: comeRead.held, step: comeRead.step };
  } finally {
    comeRead = outer;
  }
}
// The ellipsis look-alikes NFKC leaves alone (the midline, vertical and diagonal ellipses, the Mongolian ellipsis, the tricolon,
// the vertical four dots, "therefore", "because" and the proportion sign) read as the "..." NFKC makes of "\u2026" (focus round 12,
// FV11V-2): "sam at me \u22EF com" is "sam at me ... com", an address, and "look at this \u22EF com on" is refused without counting,
// as the same lines with "..." are.
const ELLIPSIS_LIKE = /[\u1801\u205D\u205E\u2234\u2235\u2237\u22EE-\u22F1]/gu;
// A run of full stops between two words, with up to one space after it, for check 36 (contactRule): one dot.
const DOTS_RUN = /(?<=[\p{L}\p{N}])\.{2,}\s?(?=[\p{L}\p{N}])/gu;
// com, net or org spelled letter by letter ("c o m", "n-e-t", "o_r_g"), with a digit for a letter ("c0m", "n3t", "0rg"), and "kom"
// right after a full stop, a full-stop look-alike or another dot mark (and a space), read as the word in every contact reading
// (focus round 12, FV11V-3): "sam at lilyart \u2022 c o m", "sam at me \u2022 c0m", "sam at me... kom hi" and "sam at lilyart
// \u{1F534} c o m" are read as the same lines with "com", as "lilyart dot c o m" and "lilyart.c0m" already were. Not before another
// letter spelled on its own: "c o m e on" spells "come". A line with none of these (STRONG_SPELLED_ANY) is not rewritten. Each
// match is a few characters at a word start: linear time.
const STRONG_SPELLED_SOURCE = `(?=[cnok0])(?:(?<![\\p{L}\\p{N}])|(?<=d[o0]t|dawt|period))(?:c[\\s\\-_*]{0,2}[o0][\\s\\-_*]{0,2}m|n[\\s\\-_*]{0,2}[e3][\\s\\-_*]{0,2}[t7]|[o0][\\s\\-_*]{0,2}r[\\s\\-_*]{0,2}[g9]`
  + `|(?<=[.${DOT_CLASS}${OTHER_DOT_MARKS}]\\s?)k[\\s\\-_*]{0,2}[o0][\\s\\-_*]{0,2}m)(?![\\p{L}\\p{N}]|[\\s\\-_*]{1,2}[\\p{L}\\p{N}](?![\\p{L}\\p{N}]))`;
const STRONG_SPELLED = new RegExp(STRONG_SPELLED_SOURCE, 'giu');
const STRONG_SPELLED_ANY = new RegExp(STRONG_SPELLED_SOURCE, 'iu');
const STRONG_OF = { c: 'com', k: 'com', n: 'net', o: 'org', 0: 'org' };
// A lone "o" between a mail provider's name and "com" stands for the dot (focus round 12, FV11V-2): NFKC makes "\u00BA" and "\u24DE"
// the letter o, so "sam at gmail\u00BA com" is delivered as "sam at gmailo com". Not before "come", and not after "yahoo", which a
// cheer stretches ("yahooo com on").
const PROVIDER_O_DOT = /(?<=(?<![\p{L}\p{N}])(?:gmail|hotmail|outlook|icloud|ymail|proton|protonmail|aol|gmx|msn))\s?o(?=\s*com(?![\p{L}\p{N}]))/giu;
const strongSpelled = (text) => (STRONG_SPELLED_ANY.test(text)
  ? text.replace(STRONG_SPELLED, (e) => (/^(?:com|net|org)$/i.test(e) ? e : STRONG_OF[e[0].toLowerCase()])) : text);
// The readings contactRule tests, each built on first use, so the strict and the lenient reading share them (neither changes
// a reading, only what the checks accept).
// A round full-stop look-alike with a space beside it is no full stop in the readings with their spaces out and in the dotted
// ones (ROUND_CLASS above). The glued shapes (HARD) cannot read a mark with a space beside it, so they read the plain skeleton
// and folded readings, as before. The strict reading also reads those readings with the marks as full stops, as round 9 did
// (the `...Stops` readings, read only where the others refuse nothing).
// The round marks read as dots (`rounds`) on the folded reading, on the skeleton and, since focus round 12 (FV11V-4), on the line
// itself: the skeleton drops the marks of an internationalised ending's letters (the breve of "\u0439" in "\u043E\u043D\u043B\u0430\u0439\u043D" and
// "\u0441\u0430\u0439\u0442", the vowel signs of an Indic one), so "sam at misha \u00B7 \u043E\u043D\u043B\u0430\u0439\u043D" is read with its ending whole, as "sam at
// misha.\u043E\u043D\u043B\u0430\u0439\u043D" always was. A line with no such mark adds no reading. The readings with a space before a full stop
// taken out (`before`) read the skeleton too (focus round 12): the fold reads an internationalised ending as other letters, so
// "sam at lilyart \u3002 \u0440\u0444" is read as "sam at lilyart . \u0440\u0444" is. A line whose skeleton is the line itself adds none.
function contactReadings(text, deep) {
  const bare = strongSpelled(text.replace(KEYCAP, '').replace(ELLIPSIS_LIKE, '...').replace(PROVIDER_O_DOT, '.'));
  const skeleton = skeletonOf(bare);
  const folded = strongSpelled(foldedOf(bare));
  const loose = ROUND_ANY.test(bare) ? bare.replace(LOOSE_ROUND, ROUND_KEPT) : bare;
  const looseSkeleton = loose === bare ? skeleton : skeletonOf(loose);
  const looseFolded = loose === bare ? folded : strongSpelled(foldedOf(loose));
  const r = { text, deep, bare, skeleton, folded, rounded: loose !== bare, looseSkeleton, looseFolded };
  r.variants = once(() => [...new Set([text, bare, skeleton, folded, endingDigits(folded), otherDots(bare), atLetters(bare)])]);
  r.digits = once(() => digitReadings(r.variants()));
  r.spaced = once(() => [...new Set([despace(bare), despace(looseSkeleton), despace(looseFolded)])]);
  r.before = once(() => [...new Set([despaceBefore(bare), despaceBefore(looseSkeleton), despaceBefore(looseFolded)])]);
  r.spacedStops = once(() => [despace(skeleton), despace(folded)].filter((v) => !r.spaced().includes(v)));
  r.beforeStops = once(() => [despaceBefore(folded)].filter((v) => !r.before().includes(v)));
  const dottedOf = (sources) => [...new Set([...sources.filter((v) => DOT_HINT.test(v)).map(dotsSpelled), ...sources.map((v) => namedOtherDots(v.replace(OTHER_DOT_ANY, '.').replace(OTHER_DOT_SPACED, '.').replace(MAIL_DOT_SPACED, '.')))])]
    .filter((v) => !r.variants().includes(v) && v !== looseFolded);
  r.dotted = once(() => dottedOf([bare, looseFolded]));
  r.dottedStops = once(() => dottedOf([folded]).filter((v) => !r.dotted().includes(v)));
  r.rounds = once(() => [...new Set([looseFolded, looseSkeleton, loose].map((v) => v.replace(ROUND_GLUED, '.')))]);
  r.collapsed = once(() => r.before().filter((v) => v.includes('..')).map((v) => v.replace(DOTS_RUN, '.')));
  r.shapes = once(() => [...new Set([text.toLowerCase(), normalize(text), ...deep])]);
  r.providers = once(() => providerReadings(bare, folded));
  return r;
}
// The checks below in order: HARD's by their index, then 20 and up (36 runs in the strict reading only). `due(n)`: whether check n runs (from `from` on), noting it as
// the current one. In the strict reading a refusal on a `...Stops` reading, or a "come" that sentenceAfterAt denied, is one the
// lenient reading may not make (`held`, so contactRefusal asks it).
function contactRule(r, atHandles, lenient, from = 0) {
  const { text, deep, skeleton, looseFolded } = r;
  const due = (n) => { if (n < from) return false; comeRead.step = n; return true; };
  const stops = r.rounded && !lenient;
  const hit = (readings, extra, test) => {
    if (readings.some(test)) return true;
    if (!stops || !extra().some(test)) return false;
    comeRead.held = true;
    return true;
  };
  for (const [index, [name, test]] of HARD.entries()) {
    if (!due(index)) continue;
    const pattern = name === 'at' && !atHandles ? AT_GLUED : test;
    if ((name === 'digits' ? r.digits() : r.variants()).some((v) => pattern.test(v))) return name;
  }
  if (due(20) && hit(r.spaced(), r.spacedStops, (shape) => spacedEmail.test(shape))) return 'at';
  if (due(21) && hit(r.before(), r.beforeStops, (shape) => SPELLED_AT_RULE.test(shape))) return 'spelled';
  // A site word before a name and a full stop with a space before it ("visit lilyart . store": focus round 7, found by the
  // round-7 property), read as the dotted form with its sentence readings ("go to school . it was fun").
  if (due(22) && hit(r.before(), r.beforeStops, (shape) => SITE_RULE.test(shape))) return 'domain';
  if (due(23) && hit(r.spaced(), r.spacedStops, (shape) => SPACED_DOMAIN.test(shape))) return 'domain';
  // A dot spelled out between two labels (DOT_SPELLED above): the rules that need "at", an @ or a site word around a domain,
  // on the reading with that dot as "." (focus round 7, FV6-2).
  if (from <= 27 && (r.dotted().length || stops)) {
    if (due(24) && hit(r.dotted(), r.dottedStops, (v) => AT_GLUED.test(v))) return 'at';
    if (due(25) && hit(r.dotted(), r.dottedStops, (v) => URL_START.test(v) || SITE_RULE.test(v))) return 'domain';
    if (due(26) && hit(r.dotted(), r.dottedStops, (v) => SPELLED_AT_SPELLED_RULE.test(v) || SPELLED_AT_SPELLED_RULE.test(despaceBefore(v)))) return 'spelled';
    if (due(27) && hit(r.dotted(), r.dottedStops, (v) => spacedEmail.test(despace(v)))) return 'at';
  }
  // Those round marks as dots (ROUND_CLASS above), on the folded reading and on the skeleton: the fold reads an
  // internationalised ending as other letters ("\u0440\u0444" is no ending once folded), and an ideographic full stop is read on the
  // skeleton, so a round mark there is read the same way ("email sam @\u041C\u0438\u0448\u0430 \u00B7 \u0440\u0444" with a \u041C\u0438\u0448\u0430 here is an address, as
  // "email sam @\u041C\u0438\u0448\u0430\u3002\u0440\u0444" is: focus round 11, FV10V-2).
  if (r.rounded) {
    if (due(28) && r.rounds().some((round) => SPELLED_AT_ROUND_RULE.test(round) || SPELLED_AT_ROUND_RULE.test(despaceBefore(round)))) return 'spelled';
    if (due(29) && r.rounds().some((round) => SITE_RULE.test(round) || SITE_RULE.test(despaceBefore(round)))) return 'domain';
    if (due(30) && r.rounds().some((round) => spacedEmail.test(despace(round)))) return 'at';
    if (due(31) && roundBare(looseFolded)) return 'domain';
  }
  if (due(32) && ([...r.shapes(), skeleton.toLowerCase()].some((shape) => PROVIDER.test(shape)) || r.providers().some((reading) => PROVIDER_FOLDED.test(reading)))) return 'spelled';
  if (due(33) && [...r.shapes(), ...r.providers()].some((shape) => PROVIDER_SPLIT.test(shape))) return 'spelled';
  // The swap rules also read the provider rule's folded readings, with a joiner between two letters taken out: the deep
  // readings expand text-speak before they join a word split by a mark, so "tel\u00B7egram" (what NFKC makes of "te\u0140egram")
  // would be read as "tell egram" there (focus round 8, FV7V-1). And an app's name split by a space, joined (SPLIT_APP).
  if (due(34)) {
    const plain = new Set([text.toLowerCase(), ...deep]);
    const joined = [text.toLowerCase(), ...r.providers()].map(joinSplitApps);
    for (const shape of [...new Set([...r.shapes(), ...r.providers(), ...joined])]) {
      if (SWAP.some((pattern) => { pattern.lastIndex = 0; return (pattern !== GAME_IS_NAME || plain.has(shape)) && pattern.test(shape); })) return 'swap';
      if (NAMES_OFFSITE.test(shape) && hasAccountName(speak(text))) return 'swap';
    }
  }
  // Also on the skeleton, case kept (a friend code is capitals): "add me \u{1F162}\u{1F150}\u{1F15C}\u{1F153}\u{1F161}\u{1F150}\u{1F166}\u{1F162}22" (focus round 8, FV7V-1).
  if (due(35) && (asksToBeFound(text) || (skeleton !== text && asksToBeFound(skeleton)))) return 'swap';
  // Focus round 12: a site word's name and its ending around an ellipsis ("go to lilyart... com", "visit lilyart... com",
  // "discord... gg slash abc"). The site and discord rules read a dot that is one full stop, so these were delivered on every
  // tree; but "go to the park... com on" could be "come". The strict reading reads the run of full stops as one dot and refuses
  // such a line, and the lenient reading never does, so it is refused without counting (a truly ambiguous shape).
  if (!lenient && due(36) && r.collapsed().some((v) => SITE_RULE.test(v) || DISCORD_GG.test(v))) {
    comeRead.held = true;
    return 'domain';
  }
  return null;
}
// Phrases the room-chat word list holds that are ordinary words here ("cock-a-doodle-doo", "pussy willow"), and
// tokens made only of digits ("455" is not "ass"): neither reaches scan().
const SCAN_SAFE = /\bcock[\s-]*a[\s-]*doodle[\s-]*do+\b|\bpussy[\s-]*(?:cats?|willows?)\b|\bpuss in boots\b/giu;
const DIGITS_ONLY = /(?<![\p{L}\p{N}])\p{N}+(?![\p{L}\p{N}])/gu;
const forScan = (clean) => speak(clean).replace(SCAN_SAFE, ' ').replace(DIGITS_ONLY, ' ');
// The severe list holds singular words, matched whole: "niggers", "faggots", "r e t a r d s" read as other words. A
// second, severe-only reading folds plurals ("-s", "-z", "-ies" to "-y") after the spaced letters are joined. The
// singular of every word it could fold into is refused on its own already.
const singularOf = (text) => text
  .replace(/(?<![a-z])([a-z]{2,})ies(?![a-z])/g, '$1y')
  .replace(/(?<![a-z])([a-z]{3,})[sz](?![a-z])/g, '$1');
function severePlural(scanText) {
  const joined = normalize(scanText);
  const singular = singularOf(joined);
  if (singular === joined) return null;
  const verdict = scan(singular);
  return verdict.severity === 'severe' ? verdict : null;
}
// The room-chat mask, word by word, never on a token of digits.
const maskWords = (clean, maskMessage) => clean.split(/(\s+)/).map((tok) => (/^\s*$/.test(tok) || /^\p{N}+[.,!?]*$/u.test(tok) ? tok : maskMessage(tok))).join('');

// The one send gate. `maskMessage` is the room-chat mask from server.js.
//   refused:   { ok: false, error: 'language', report, terms, strong }  or  { ok: false, error: 'contact_details', rule, alert, strong, concern, ambiguous? }
//   delivered: { ok: true, text, masked, flags, alert, strong, concern }
// `concern` names each alert class that matched and the words that matched it, for the moderator's report. `strong` is true for
// a report the moderators must get even when ordinary talk has used up the usual budget: a blocked word or phrase that is
// not one of the game-like death phrases, an alert from a rule that is not one of the known-ambiguous ones, and a refused
// contact detail with an alert class in it (server/messages.js keeps a reserve for these).
// `atHandles: false` is room chat's second reading of a line that has @mentions (contactDetail above).
export function gateMessage(input, { maskMessage, atHandles = true }) {
  const clean = cleanMessage(input);
  if (!clean) return { ok: false, error: 'empty_message' };
  if ([...clean].length > MESSAGE_MAX) return { ok: false, error: 'too_long' };
  const deep = deepReadings(clean);
  const readings = readingsOf(clean, deep);
  const verdict = scan(forScan(clean));
  if (verdict.severity === 'severe') return { ok: false, error: 'language', report: true, terms: verdict.terms.slice(0, 6), strong: true };
  const plural = severePlural(forScan(clean));
  if (plural) return { ok: false, error: 'language', report: true, terms: plural.terms.slice(0, 6), strong: true };
  const refused = refuseHit(readings);
  if (refused) return { ok: false, error: 'language', report: true, terms: [refused.text], strong: !refused.weak };
  const { alerts, soft, strong } = alertsIn(readings);
  const alert = alerts.length > 0;
  const concern = alerts.map(({ label, text }) => ({ label, text: text.slice(0, 60) }));
  // A truly ambiguous contact refusal (contactRefusal: an address or "come" after an ellipsis or a round mark) with no alert
  // class in the line is marked `ambiguous`: refused, but it counts toward neither the cool-off nor the signals report (room
  // chat's chatRefusalCategory; focus round 11).
  const { rule, ambiguous } = contactRefusal(clean, deep, { atHandles });
  if (rule) return { ok: false, error: 'contact_details', rule, alert, strong: alert, concern, ...(ambiguous && !alert ? { ambiguous: true } : {}) };
  let text = clean;
  if (verdict.hit) {
    text = maskWords(clean, maskMessage);
    // A spaced-out spelling ("d a m n") is a hit for the whole text that the word-by-word mask cannot hide.
    if (text === clean) return { ok: false, error: 'language', report: false, terms: verdict.terms.slice(0, 6) };
  }
  const flags = [];
  const tokened = numberTokens(speak(clean));
  if (readings.some((reading) => CONTACT_RE.test(numberTokens(reading).replace(NOT_CONTACT, ' ')))
      || (!tokened.includes(' ') && /[\p{N}_]/u.test(tokened) && hasAccountName(tokened))) flags.push('contact');
  if (alert || soft.length || readings.some((reading) => { const quiet = reading.replace(NOT_CONCERN, ' '); return CONCERN_RE.test(quiet) || SOFT.test(quiet); })) flags.push('concern');
  return { ok: true, text, masked: text !== clean, flags, alert, strong: alert && strong, concern };
}

// A 12-character friend code inside public room chat (server.js S13). At least one digit and one letter.
const FRIEND_CODE_IN_TEXT = /(?<![A-Za-z0-9])(?=[A-Za-z2-9]{0,11}[2-9])(?=[A-Za-z2-9]{0,11}[A-Za-z])[A-HJ-NP-Za-hj-np-z2-9]{12}(?![A-Za-z0-9])/g;
export function maskFriendCodes(text) {
  return String(text).replace(FRIEND_CODE_IN_TEXT, (code) => '*'.repeat(code.length));
}
// A Jam Pass gift code (docs/specs/gift.md 7.11) in public chat and public text. The text is read code point by code
// point, more widely than the unwrap box reads a code: accents and other marks, zero-width and other format characters
// dropped, then NFKC (fullwidth, circled and styled forms), look-alike letters as Latin (server/lookalikes.js), upper
// case. In that reading a word of the gift alphabet only (no vowels, no 0 1 L S Y Z) is a group. A word with other
// letters or digits in it (joiners) still reads as a code when it has at most one joiner for every three symbols and
// 4 or more symbols with a digit 2-9 ("89BBoHKMD", "89BBaHKMDaVDQ8a829T") or 7 or more without one ("BBoHKMDoVDQ"):
// it is one group of its symbols. Otherwise a word with a digit 2-9 gives its runs of 3 or more symbols as groups,
// runs with at most 3 other characters between them joined ("89BBlolHKMDlolVDQ8"); shorter runs count for nothing,
// so names like "Batman123", "Tommy99" or "bluebird22" do not add up. Plain words ("length", "night", "background")
// never count: with no digit, only the whole-word rule above applies. Groups with at most 8 characters between them
// that are neither letters nor digits (spaces, punctuation, symbols, emoji) are one stretch, so "89BB/HKMD",
// "89BB + HKMD" and "8 9 B B" join (a run inside a word joins the word before or after only when it reaches that
// word's edge). Stretches of 4 or more symbols with at most 24 characters of anything between them are one run
// ("89BB then HKMD", "89BB-HKMD and then VDQ8"). A run of 12 or more symbols with a letter and a digit (a whole code,
// or three of its groups) is masked: each group becomes '*' (a whole-word group with its joiners) and everything else
// stays. Never a group: ordinals and clock times ("23rd", "25th", "9pm", and with a joiner "21st", "100th", "10am") and
// a hex colour after '#' ("#ff8822", "#a3b4c5"), which a code's random groups match only by chance, so dates and
// palettes in a title are not read as a code. Known limit: a joiner after every symbol or two ("8o9oBoB…") is not read.
const GIFT_GROUP = /^[2-9BCDFGHJKMNPQRTVWX]+$/;
const GIFT_SYMBOL = /[2-9BCDFGHJKMNPQRTVWX]/;
const GIFT_NOT_A_GROUP = /^\d{1,2}(?:ND|RD|TH|PM)$/;
const GIFT_ORDINAL = /^\d+(?:ST|ND|RD|TH|AM|PM)$/;
const GIFT_HEX_COLOUR = /^(?:[0-9A-F]{3}|[0-9A-F]{6})$/;
const GIFT_DROPPED = /[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;
const GIFT_WORD_CHAR = /[\p{L}\p{N}]/u;
const GIFT_JOIN_MAX = 8;
const GIFT_GAP_MAX = 24;
const GIFT_STRETCH_MIN = 4;
const GIFT_RUN_MIN = 12;
const GIFT_PIECE_MIN = 3;
const GIFT_PIECE_JOIN_MAX = 3;
// The groups of the word chars[start, end): [{ from, to, symbols }], empty when it holds none.
function giftWordGroups(chars, start, end) {
  const word = chars.slice(start, end).join('');
  if (chars[start - 1] === '#' && GIFT_HEX_COLOUR.test(word)) return [];
  if (GIFT_GROUP.test(word)) return GIFT_NOT_A_GROUP.test(word) ? [] : [{ from: start, to: end, symbols: word }];
  if (GIFT_ORDINAL.test(word)) return [];
  let symbols = '';
  for (let k = start; k < end; k += 1) if (GIFT_SYMBOL.test(chars[k])) symbols += chars[k];
  const digit = /[2-9]/.test(symbols);
  if ((end - start - symbols.length) * 3 <= symbols.length && symbols.length >= (digit ? 4 : 7)) {
    return [{ from: start, to: end, symbols }];
  }
  if (!digit) return [];
  const groups = [];
  for (let k = start; k < end;) {
    if (!GIFT_SYMBOL.test(chars[k])) { k += 1; continue; }
    let to = k;
    while (to < end && GIFT_SYMBOL.test(chars[to])) to += 1;
    if (to - k >= GIFT_PIECE_MIN) {
      const last = groups[groups.length - 1];
      const piece = chars.slice(k, to).join('');
      if (last && k - last.to <= GIFT_PIECE_JOIN_MAX) { last.to = to; last.symbols += piece; } else groups.push({ from: k, to, symbols: piece });
    }
    k = to;
  }
  return groups;
}
// One code point's reading (ASCII is only upper-cased), remembered for the few thousand other code points seen most.
const giftReadCache = new Map();
function giftReadPoint(point) {
  if (point.charCodeAt(0) < 0x80) return point.toUpperCase();
  let read = giftReadCache.get(point);
  if (read === undefined) {
    read = [...point.normalize('NFKD').replace(GIFT_DROPPED, '').normalize('NFKC')].map((ch) => foldLetters(ch).toUpperCase()).join('');
    if (giftReadCache.size >= 4096) giftReadCache.delete(giftReadCache.keys().next().value);
    giftReadCache.set(point, read);
  }
  return read;
}
// The reading, one character per entry, and for each the index of the code point of `text` it came from.
function giftReading(text) {
  const points = [...text];
  const chars = [];
  const owner = [];
  points.forEach((point, i) => {
    for (const ch of giftReadPoint(point)) { chars.push(ch); owner.push(i); }
  });
  return { points, chars, owner };
}
export function maskGiftCodes(text) {
  const source = String(text);
  const { points, chars, owner } = giftReading(source);
  const stretches = [];
  let stretch = null;
  for (let i = 0; i < chars.length;) {
    if (!GIFT_WORD_CHAR.test(chars[i])) { i += 1; continue; }
    let end = i;
    while (end < chars.length && GIFT_WORD_CHAR.test(chars[end])) end += 1;
    const groups = giftWordGroups(chars, i, end);
    if (!groups.length) stretch = null;
    for (const group of groups) {
      // A group joins the stretch before it only across characters that are neither letters nor digits.
      if (stretch && group.from === i && stretch.open && i - stretch.end <= GIFT_JOIN_MAX) {
        stretch.end = group.to;
        stretch.spans.push([group.from, group.to]);
        stretch.symbols += group.symbols;
      } else {
        stretch = { start: group.from, end: group.to, spans: [[group.from, group.to]], symbols: group.symbols };
        stretches.push(stretch);
      }
      stretch.open = group.to === end;
    }
    i = end;
  }
  const masked = new Set();
  let run = [];
  const finish = () => {
    const symbols = run.map((s) => s.symbols).join('');
    if (symbols.length >= GIFT_RUN_MIN && /[0-9]/.test(symbols) && /[A-Z]/.test(symbols)) {
      for (const s of run) for (const [from, to] of s.spans) for (let k = from; k < to; k += 1) masked.add(owner[k]);
    }
    run = [];
  };
  for (const s of stretches) {
    if (s.symbols.length < GIFT_STRETCH_MIN) continue;
    if (run.length && s.start - run[run.length - 1].end > GIFT_GAP_MAX) finish();
    run.push(s);
  }
  finish();
  return masked.size ? points.map((point, i) => (masked.has(i) ? '*' : point)).join('') : source;
}
