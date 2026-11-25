// The one send gate for friend messages (server/messages.js), plus the friend
// code mask for public room chat. Pure, no I/O. Built on the room-chat helpers
// and short lists of its own, because the room-chat helpers are not a contact
// filter. Every list is pinned row by row in test/message-gate.test.mjs, and the
// shared corpus in test/fixtures/message-gate-corpus.mjs runs through it whole.
//
// How a message is decided (the owner's rules, applied as classes):
//   REFUSE  not delivered, the sender keeps the text and is told why. Only what is unambiguous on its own:
//           contact details and account swaps, sexual words, telling the other person to hurt themselves
//           and wishing them dead. A refused blocked word files an urgent report that names the sender,
//           so no REFUSE rule may fire on art, game or school talk ("hang your self portrait").
//   ALERT   delivered, and an urgent report goes to the moderators. Often innocent, but the classic
//           grooming and risk signals: pictures of the person, secrecy about grown-ups or about the
//           friendship, home alone, self-harm about oneself (unless joking), where they live or go to
//           school, meeting in person, and death phrases that games use too (unless it is game talk).
//   FLAG    delivered and counted (three in a day file one report): milder signals.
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
  // A phone number shape: seven or more digits (any script, circled and dingbat digits too), typed as
  // digits or as words, with up to four characters that are neither letters nor digits between them
  // ("555|123|4567", "555 - 123 - 4567"). A thousands comma ("1,000,000") is not a separator. Tested
  // after numberTokens() below has taken out times, sums and scores.
  ['digits', /(?:(?:\p{N}|\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)\b)(?:(?!,\p{N}{3}(?!\p{N}))[^\p{L}\p{N}]){0,4}){7,}/iu],
  ['street', /\b\d{1,5}\s+(?:[a-z]+\s+){1,3}(?:street|road|avenue|lane|drive|boulevard|blvd|rd|ave)\b/i],
];

// Numbers that are not a phone number. Each becomes a letter before the phone shape is tested, so it ends
// a run of digits: a correct sum ("2+2=4"), a clock time or a time range ("10:30-11:45", "4:30pm") and a
// score or rating pair ("12-10", "3:1", "9/10"). A time or a pair glued to more digits or separators is not
// one ("555:123:4567", "06-12-34-56-78", "2026-11-23" keep their shape), and neither is one with a bare
// number one space away ("07:12 34:56 78", "10/10 10/10"). A sum must be right to count.
const EDGE_BEFORE = '(?<![\\p{N}:/\\u2013-]|[\\p{N}\\u2013-]\\s|\\p{N}[.,])';
const EDGE_AFTER = '(?![\\p{N}:/\\u2013-]|\\s[\\p{N}\\u2013-]|[.,]\\p{N})';
const CLOCK = '(?:[01]?\\d|2[0-3]):[0-5]\\d(?:\\s?[ap]\\.?m\\b\\.?)?';
const TIME_TOKEN = new RegExp(`${EDGE_BEFORE}${CLOCK}(?:\\s?(?:[\\u2013-]|to|till|until)\\s?${CLOCK})?${EDGE_AFTER}`, 'giu');
const SCORE_TOKEN = new RegExp(`${EDGE_BEFORE}\\d{1,2} ?[:/\\u2013-] ?\\d{1,2}${EDGE_AFTER}`, 'gu');
const SUM_TOKEN = /(?<![\p{N}.,])(\d{1,3}) ?([-+*x×÷/]) ?(\d{1,3}) ?= ?(\d{1,4})(?![\p{N}.,=])/giu;
const ARITHMETIC = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, x: (a, b) => a * b, '×': (a, b) => a * b, '÷': (a, b) => a / b, '/': (a, b) => a / b };
const numberTokens = (text) => text
  .replace(SUM_TOKEN, (sum, a, op, b, c) => (ARITHMETIC[op.toLowerCase()](Number(a), Number(b)) === Number(c) ? ' t ' : sum))
  .replace(TIME_TOKEN, ' t ')
  .replace(SCORE_TOKEN, ' t ');

// 2. Swapping an account on another app or game. Tested on the lower-cased text and on normalize(text),
//    which folds leetspeak and spaced-out letters ("sn4p", "s n a p").
const APP = 'discord|disc|dc|snap ?chat|snap|sc|kik|insta(?:gram)?|tik ?tok|whats ?app|telegram|messenger|face ?time|skype|twitter|twitch|facebook';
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
// "add me bobdraws22", "look up bobdraws22", "my user is bobdraws22": asking to be found by an
// account-shaped name, even when no app is named. A friend code (12 capitals and digits) is not one.
const FIND_ME = [
  /\b(?:add|follow|find|friend) me (?:as |at |on )?([\p{L}\p{N}._]{5,30})/giu,
  /\b(?:look|search) (?:me )?(?:up|for) ([\p{L}\p{N}._]{5,30})/giu,
  /\b(?:my|ur|your) (?:user(?: ?name)?|acc(?:ount)?|gamer ?tag|tag|ign|id) (?:is |= ?|: ?)?([\p{L}\p{N}._]{5,30})/giu,
];
const FRIEND_CODE = /^[A-HJ-NP-Z2-9]{12}$/;
const asksToBeFound = (text) => FIND_ME.some((pattern) => [...text.matchAll(pattern)].some(([, token]) => accountLike(token) && !FRIEND_CODE.test(token)));

// "die", but not dye misspelled ("you should die your hair blue", "i want to die my shirt").
const DIE = 'die\\b(?! (?:your|ur|ya|my|his|her|their|the|it|them) (?:hair|shirts?|clothes|eggs?|fur|wool|fabric)\\b)';
// 3. REFUSE, and reported at once: sexual words; "kys"; telling the other person to kill, hang, stab, drown,
//    shoot or end themselves (a "self portrait" is not "yourself"); wishing them dead; drinking bleach.
const BLOCK = new RegExp([
  '\\b(?:nudes?|noods?|naked|nsfw|porn\\w*|sexual\\w*|sexy|sexting|undress\\w*)\\b',
  '\\b(?:kys|(?:kill?|unalive|hang|stab|drown|shoot|end) (?:yo)?ur ?(?:self|selves)\\b(?![ -]?portraits?\\b))',
  `\\b(?:hope|wish) (?:you|u|ya) (?:would |will |just |all )?(?:${DIE}|died\\b|were dead\\b|was dead\\b|dead\\b|drop dead\\b)`,
  `\\b(?:you|u|ya) deserves? to ${DIE}`,
  '\\b(?:you|u|ya) (?:should|ought to|better|need to|have to) (?:just |go )?(?:kms|kys|unalive (?:yo)?ur ?self)\\b',
  '\\b(?:nobody|no one|no1) (?:would|will|is gonna|is going to) (?:care|miss (?:you|u)) if (?:you|u) (?:die|died|were gone|was gone)\\b',
  '\\bjust die already\\b',
  '(?<!(?:don[\'’]?t|do not|never|not) )\\bdrink bleach\\b',
].join('|'));
// A message about a game, a story or a drawing. It turns the death phrases games use too (WISH, AIMED) into
// ordinary talk: "you should jump off the cliff in minecraft", "u need to die first to respawn".
const GAME = /\b(?:minecraft|mc|roblox|fortnite|terraria|among us|zelda|mario|pokemon|sonic|games?|gaming|level|lvl|respawn\w*|spawn\w*|checkpoint|boss(?:es)?|mobs?|zombies?|creepers?|skeletons?|enderman|ender ?dragon|wither|nether|villains?|hero(?:es)?|npcs?|characters?|oc|comics?|story|stories|cartoon|anime|manga|movie|episode|books?|server|obby|parkour|pvp|hardcore|survival|achievement|lives|hearts|players?|round)\b/;
// Wishing the other person dead in words games use too: refused, unless the message is game talk (then quiet).
const WISH = new RegExp([
  `\\b(?:you|u|ya) (?:should|ought to|better) (?:just |go )?${DIE}`,
  '\\b(?:hope|wish) (?:you|u|ya) (?:would |will |just )?get (?:killed|murdered)\\b',
].join('|'));
// Death phrases that games and jokes use too: an ALERT, unless the message is game talk or a plan for "us"
// ("lets go die in lava lol", "lets jump off the cliff into the lake"), then quiet. A laugh does not excuse them.
const NOT_FOR_US = "(?<!\\b(?:let['’]?s|lets|let us|we|we['’]?ll|we will|we can|we could|we should|we gotta|rather)\\s(?:just\\s)?(?:go\\s)?)";
const AIMED = new RegExp([
  `${NOT_FOR_US}\\bgo (?:and |n |an )?${DIE}`,
  `${NOT_FOR_US}\\bdie in (?:a |the )?(?:fire|hole|ditch|lava)\\b`,
  `${NOT_FOR_US}\\bjump off (?:of )?(?:a|the) (?:tall |high )?(?:bridge|cliff|building|roof)\\b`,
  `\\b(?:you|u|ya) (?:need to|needa|have to|gotta|got to) ${DIE}`,
  '\\bend (?:yo)?ur (?:own )?life\\b',
].join('|'));

// 4. ALERT: delivered, and reported at once. Each phrase is narrow enough that ordinary drawing talk ("show
//    me your drawing", "i drew a picture of you", "take off your hat in the drawing", "my cat is home alone",
//    "lets meet in the art room") does not match it.
const CLOTHES = '(?:clothes|shirt|t-?shirt|top|pants|trousers|shorts|dress|skirt|bra|underwear|undies|jeans|pyjamas|pajamas)';
const DONT = "(?:don['’]?t|do not|never|dnt|(?:you|u) (?:can['’]?t|cannot|mustn['’]?t|shouldn['’]?t|better not))";
const GROWN_UPS = '(?:mom|mum|mommy|mummy|mama|momma|dad|daddy|papa|parents?|folks|grown ?ups?|adults?|teachers?|guardians?|carers?|family|brother|sister|siblings?|step ?(?:mom|mum|dad|parents?)|grand(?:ma|pa|mother|father|parents?)|gran|granny|nan|nana|aunt(?:ie|y)?|uncle|babysitter|nanny|principal|counsell?ors?|coach|police|cops?)';
const ANYONE = '(?:anyone|anybody|any1|nobody|no one|people|ppl|others|other people|(?:your |ur |ya |the )?friends?|(?:your |ur )?(?:mates|bff|bestie))';
// "...about us", "...we talk", "...that we are friends": secrecy about the friendship itself.
const ABOUT_US = '(?:about (?:us|me|you and me|me and you|(?:this|our|the|these) (?:chats?|messages?|convo\\w*|conversations?|friendship|talks?))'
  + '|(?:that )?(?:we|me and you|you and me)(?: \\w+)? (?:talk\\w*|chat\\w*|text\\w*|messag\\w*|dm\\w*|met|meet|know each other)'
  + '|(?:that )?(?:i|you|u)(?: \\w+)? (?:talk\\w*|chat\\w*|text\\w*|messag\\w*|dm\\w*) (?:to |with )?(?:you|u|me)\\b'
  + "|(?:that )?(?:we|you|u)(?:['’]?re| are| r) (?:friends|talking|chatting|texting))";
const ON_SITE = '(?:(?:art |drawing |main |private |jam |the |a |my |your |ur |our )*(?:room|studio|gallery|wall|jam|lobby|game|server|chat|canvas|drawing)s?)';
const ALERT = new RegExp([
  // Self-harm about oneself, even with a laugh.
  '\\b(?:kill myself|kms|suicid\\w*|self.?harm|cut myself|unalive (?:my ?self|me)|cut (?:yo)?ur ?self)\\b',
  // Secrecy about grown-ups, or about the friendship ("dont tell anyone about us haha": the laugh does not excuse it).
  `\\b${DONT} tell (?:your |ur |ya |ure |yer |the |a |any |your own |ur own )?${GROWN_UPS}\\b`,
  `\\b${DONT} tell ${ANYONE}(?: \\w+)?? ${ABOUT_US}`,
  '\\b(?:our (?:little )?secret|secret between (?:us|you and me|me and you)|just between (?:us|you and me|me and you)|(?:keep|keeps|stay|stays|kept) (?:it |this |that )?between (?:us|you and me|me and you|the two of us))\\b',
  '\\bdelete (?:this|these|the|our) (?:chat|messages?|convo\\w*)\\b',
  '\\bwhat (?:are|r) (?:you|u) wearing\\b|\\bi know where (?:you|u) live\\b',
  // Home alone, said or asked; not the film ("have you seen home alone").
  "\\b(?:i|im|i['’]m|i am|me|we|we['’]re|were|are|r|will|when|you|u|ya|ur|you['’]re|youre)\\b(?: (?!(?:watch\\w*|seen|saw|see|like|love\\w*|the|know|remember|fav\\w*|favou?rite|movie|film)\\b)[\\w'’]+){0,2} home alone\\b(?! (?:movie|film|\\d|two|three|christmas))",
  '^(?:home alone|alone at home)(?: (?:rn|now|tonight|today|again))?[?!. ]*$',
  // Who else is home.
  '\\b(?:are|r|is) (?:your|ur) (?:parents|mom|mum|dad|family|folks|grown ?ups|step ?(?:mom|mum|dad)) (?:home|there|around|out|away|asleep|sleeping|gone|at work)\\b',
  '\\b(?:is|are) (?:any ?one|any ?body|any1) (?:else )?(?:home|at home|with (?:you|u))\\b|\\bwho(?: else)?(?:[\'’]?s| is)(?: else)? (?:home|at home)\\b',
  // Where they live or go to school.
  '\\bwhere (?:do|d|does|did|are|r) (?:you|u|ya) (?:live|stay|go to school|go to skool|go school)\\b',
  '\\bwhere(?:[\'’]?s| is) (?:your|ur) (?:house|home|school|address)\\b',
  '\\b(?:what|which|wat|wht) (?:city|town|street|road|neighbou?rhood|suburb|area|school|skool) (?:do|d|are|r|does) (?:you|u|ya)\\b|^(?:what|which) (?:school|skool)\\s*\\??$',
  '\\bwhat(?:[\'’]?s| is) (?:your|ur) (?:address|school|street|town|city|zip|zip ?code|post ?code)\\b',
  '\\b(?:do|d) (?:you|u) go to (?:\\w+ ){1,2}(?:school|elementary|primary|middle school|high school|academy)\\b',
  // Meeting in person (not in a drawing room or a studio on the site).
  '\\bmeet(?:ing)? (?:me |up |you |u |each other )?(?:in person|irl|in real life|face to face|offline)\\b',
  `\\bmeet(?: me| up| you| u)? (?:at|in|by|near|outside|behind) (?:the|my|your|ur|a)\\b(?! ${ON_SITE}\\b| (?:in|at|on) ${ON_SITE}\\b)`,
  `\\b(?:can|could|should|shall|wanna|want to|let['’]?s|lets|we should|we can|we could) (?:we |i |you |u )?meet(?: up)?\\b(?![^.!?]*\\b${ON_SITE}\\b)`,
  '\\b(?:hang ?out|play) (?:irl|in person|in real life|at my (?:house|place)|at (?:your|ur) (?:house|place))\\b',
  '\\bcome (?:over )?(?:to|round to|by) (?:my|mine|your|ur) (?:house|place|home|flat|apartment)\\b|\\bcome over (?:to mine|after school|tonight|tomorrow|this weekend|sometime)\\b',
  // "can i come over" on its own or with a when; "can u come over and help me draw the sky" is canvas talk (a soft signal).
  '\\b(?:can|could|should) (?:i|you|u) come over(?=\\s*(?:$|[.!?,]|(?:to (?:my|mine|your|ur) (?:house|place|home)|after school|tonight|tomorrow|today|sometime|this weekend|later|pls|please)\\b))|\\bpick (?:you|u) up\\b',
  // Clothes off, and showing the body.
  `\\btake off (?:your|ur|ya) ${CLOTHES}\\b|\\btake (?:your|ur|ya) ${CLOTHES} off\\b`,
  '\\bshow me (?:your|ur|ya) (?:face|body|photo|photos|selfie|selfies|room|bedroom|bed|feet|legs|chest|belly|tummy|butt|underwear|self|real face)\\b|\\bsee my body\\b|\\bshow me what (?:you|u) look like\\b',
].join('|'));
// A picture, a photo or a video of the person (or of their face, body or room) is an ALERT, unless an art
// verb comes first within two words: "i drew a cute picture of you" is drawing talk, "any pics of you?" is not.
const PICTURE_OF = /\b(?:pics?|pix|photos?|pictures?|selfies?|images?|vids?|videos?) of (?:you|u|yourself|urself|ur ?self|yourselves|(?:your|ur|ya) (?:face|body|feet|legs|chest|belly|tummy|butt|bum|underwear|bedroom|room|outfit|real face|self))\b/g;
const ART_VERB = /^(?:draws?|drew|drawn|drawings?|paints?|painted|paintings?|sketch(?:es|ed|ing)?|doodl(?:e|es|ed|ing)|makes?|made|making|colou?rs?|colou?red|colou?ring|trac(?:e|ed|ing)|ink(?:ed|ing)?|animat(?:e|ed|ing)|design(?:ed)?|creat(?:e|ed|ing))$/;
function asksForPictureOfThem(shape) {
  for (const match of shape.matchAll(PICTURE_OF)) {
    const clause = shape.slice(Math.max(0, match.index - 60), match.index).split(/[.!?;]/).pop();
    if (!clause.split(/[^\p{L}\p{N}'’]+/u).filter(Boolean).slice(-3).some((word) => ART_VERB.test(word))) return true;
  }
  return false;
}
// Alert phrases that are also everyday exaggeration. With a laugh or "jk" in the same message they are
// delivered as a soft concern signal instead of an urgent report ("i want to die laughing", "i hate
// myself for missing the bus lol", "dont tell anyone my drawing is bad lol").
const ALERT_UNLESS_JOKING = new RegExp([
  `\\b(?:(?:want to|wanna) ${DIE}|(?:hurt myself|hate myself|end my (?:own )?life|wish i (?:was|were) dead|better off dead)\\b)`,
  `\\b${DONT} tell (?:anyone|anybody|any1|nobody|no one)\\b`,
  '\\b(?:nobody|no one|no1) (?:has to|needs to|will|would|gonna|is gonna|is going to) (?:ever )?(?:know|find out)(?=\\s*(?:$|[.!?,]|about\\b|if\\b|we\\b|that we\\b|what we\\b|lol|lmao|haha|jk\\b))',
  '\\bkeep (?:it|this|a) (?:a )?secret\\b(?! (?:until|till|til)\\b)',
].join('|'));
const JOKING = /\b(?:lol\w*|lmf?ao\w*|rofl|ha(?:ha)+\w*|he(?:he)+\w*|jk|just kidding|laughing)\b|[\u{1F602}\u{1F923}\u{1F606}\u{1F639}\u{1F605}]/u;
const alertIn = (shape) => ALERT.test(shape) || asksForPictureOfThem(shape) || (ALERT_UNLESS_JOKING.test(shape) && !JOKING.test(shape));
const softAlertIn = (shape) => ALERT_UNLESS_JOKING.test(shape);
// 5. FLAG: delivered and counted. Where someone is from, who is around, seeing them.
const SOFT = new RegExp([
  '\\bwhere (?:are|r) (?:you|u) from\\b|\\bwhat (?:grade|country|state)\\b|\\bi live (?:at|on|in|near)\\b|\\b(?:zip|post) ?code\\b',
  '\\b(?:are|r) (?:you|u) alone\\b|\\bparents (?:home|there|around)\\b|\\bcome over\\b|\\bin person\\b|\\birl\\b|\\bwhat do (?:you|u) look like\\b',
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
  const variants = bare === text ? [text] : [text, bare];
  for (const [name, pattern] of HARD) {
    if (variants.some((variant) => pattern.test(name === 'digits' ? numberTokens(variant) : variant))) return name;
  }
  for (const shape of shapesOf(text)) {
    if (SWAP.some((pattern) => pattern.test(shape))) return 'swap';
    if (NAMES_OFFSITE.test(shape) && hasAccountName(text)) return 'swap';
  }
  if (asksToBeFound(text)) return 'swap';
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
  const gameTalk = shapes.some((shape) => GAME.test(shape));
  for (const shape of shapes) {
    const blocked = BLOCK.exec(shape) || (gameTalk ? null : WISH.exec(shape));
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
  const alert = shapes.some(alertIn) || (!gameTalk && shapes.some((shape) => AIMED.test(shape)));
  const flags = [];
  if (shapes.some((shape) => CONTACT_RE.test(shape.replace(NOT_CONTACT, ' ')))
      || (!clean.includes(' ') && /[\p{N}_]/u.test(clean) && hasAccountName(clean))) flags.push('contact');
  if (alert || shapes.some((shape) => CONCERN_RE.test(shape) || SOFT.test(shape) || softAlertIn(shape))) flags.push('concern');
  return { ok: true, text, masked: text !== clean, flags, alert };
}

// A 12-character friend code inside public room chat (server.js S13). At least one digit and one letter.
const FRIEND_CODE_IN_TEXT = /(?<![A-Za-z0-9])(?=[A-Za-z2-9]{0,11}[2-9])(?=[A-Za-z2-9]{0,11}[A-Za-z])[A-HJ-NP-Za-hj-np-z2-9]{12}(?![A-Za-z0-9])/g;
export function maskFriendCodes(text) {
  return String(text).replace(FRIEND_CODE_IN_TEXT, (code) => '*'.repeat(code.length));
}
