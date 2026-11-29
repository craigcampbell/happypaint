// My Sketchbook: the pure half (docs/specs/sketchbook.md, sections 5, 7.4, 7.8, 8 and 15).
// A signed-in person's own book of finished pictures at /ist?=<handle>. This is a
// separate feature from the Inktober sketchbooks (server/sketchbooks.js and the
// /api/sketchbooks routes), which it never touches.
//
// Everything here is pure: constants, the book and page shapes, the handle and
// text rules, the check keys, the one access predicate (pageIsLive) and every
// view the API sends. No I/O; the store, the image pipeline, the check service
// and the routes live in their own modules.
import { createHash } from 'node:crypto';

import { benignAnimals, checkEventText, checkPlanText, foldForLure, lurePattern, unmaskForLure } from './eventText.js';
import { isReservedName } from './friends.js';
import { CONTACT_RE, CONCERN_RE } from './moderation/console.js';
import { normalize as foldText, scan } from './moderation/textFilter.js';
import { handleShapeOk, istUrl } from '../src/utils/istUrl.js';
import { SKETCHBOOK_ADJECTIVES, SKETCHBOOK_NOUNS } from '../src/data/mySketchbookWords.js';

export const MY_SKETCHBOOK_CHECK_VERSION = 'msb-check-1';
export const MY_SKETCHBOOK_NAME_VERSION = 'msb-name-1';
export const MY_SKETCHBOOK_CONSENT_VERSION = 'msb-public-1';

export const PAGE_ID_RE = /^pg_[A-Za-z0-9_-]{16}$/;
export const IMAGE_ID_RE = /^[A-Za-z0-9_-]{22}$/;
export const BOOK_ID_RE = /^bk_[A-Za-z0-9_-]{16}$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const ART_ID_RE = /^art_[a-z0-9]{1,40}$/;

export const TITLE_MAX = 60;
export const CAPTION_MAX = 280;
export const BOOK_TITLE_MAX = 60;
export const DEFAULT_MAX_PAGES = 300;
export const VARIANTS = Object.freeze(['full', 'view', 'thumb']);
// The copy the image check sees (7.3) and the copies anyone may load through /api/sketchbook/img:
// never one larger than the checked copy (focus fixer V2-S1), so small writing that is unreadable
// at 1024 px can't become readable in public at 2048 px. 'full' stays for the owner's own routes
// ("Draw on this page", Share) and for moderators.
export const CHECKED_VARIANT = 'view';
export const PUBLIC_VARIANTS = Object.freeze([CHECKED_VARIANT, 'thumb']);

export const CHECK_STATES = Object.freeze(['none', 'pending', 'passed', 'blocked', 'unavailable']);
export const CHECK_CATEGORIES = Object.freeze(['none', 'person', 'personal_info', 'sexual', 'violence', 'self_harm', 'hate', 'not_art', 'other']);
const UNAVAILABLE_REASONS = new Set(['off', 'budget', 'provider']);
// Image-only blocks are remembered per picture so a caption edit cannot launder them (7.4).
export const IMAGE_BLOCK_CATEGORIES = Object.freeze(['person', 'sexual', 'violence', 'self_harm', 'hate', 'not_art', 'other']);
export const SEVERE_CATEGORIES = Object.freeze(['sexual', 'self_harm']);

// Words a handle may not be, or hold as an underscore-separated part (15.4).
export const RESERVED_HANDLE_WORDS = Object.freeze([
  'ist', 'me', 'api', 'admin', 'sketchbook', 'drawesome', 'official', 'support', 'help', 'mod', 'staff',
  'null', 'undefined', 'root', 'system', 'everyone', 'here',
]);
const FRIEND_CODE_SHAPE = /^[A-HJ-NP-Z2-9]{12}$/;
// Parts that state an age or a school year ("age_nine", "grade_4", "born_2016"): the lure rule's
// age targeting, which the event text rule only sees with digits.
const AGE_PARTS = new Set(['age', 'aged', 'ages', 'yo', 'yrs', 'yearsold', 'yearold', 'yrsold', 'grade', 'born', 'bday', 'birthday', 'teen', 'preteen', 'tween', 'grader']);
// Parts that turn a handle into an email address or a web address ("bob_gmail_com").
const EMAIL_PARTS = new Set(['gmail', 'yahoo', 'hotmail', 'outlook', 'icloud', 'aol', 'proton', 'protonmail', 'email', 'mail', 'com', 'net', 'org', 'dot', 'at', 'www', 'http', 'https']);
// Fixer V1-S2 (defence in depth; the AI name check still decides before anything is public).
// Hate words the site's word list does not hold, as a whole part or a run of neighbouring parts
// ("nazi_art", "na_zi_art", "n4zi"), never inside a longer word (Nazia, Nazir are names).
const HATE_PARTS = new Set(['nazi', 'nazis', 'neonazi', 'neonazis', 'hitler', 'swastika', 'swastikas', 'kkk', 'siegheil', 'heilhitler', 'whitepower', 'whitepride']);
// Long, unambiguous ones are refused anywhere in the joined handle ("hitlerfan").
const HATE_ANYWHERE = ['hitler', 'swastika', 'siegheil', 'whitepower', 'kkk'];
// Exact handles that pose as the people who run the site.
const RESERVED_EXACT = new Set(['owner', 'founder', 'theowner']);
// School words, as a part or a run ("lincoln_elementary", "oak_high_school").
const SCHOOL_PARTS = new Set(['elementary', 'academy', 'kindergarten', 'preschool', 'highschool', 'middleschool', 'primaryschool', 'gradeschool', 'juniorhigh', 'prepschool']);
const BRAND = 'drawesome';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const str = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const num = (value, fallback = null) => (Number.isFinite(Number(value)) && value !== null && value !== '' ? Number(value) : fallback);
const posInt = (value) => (Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : 0);
const plainObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

// The site block key for an account, as /admin/users shows it (server.js sanitizeKey).
export function userKeyFor(profileId) {
  return `pb:${String(profileId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)}`;
}

// ---- Handles ----------------------------------------------------------------------------------

// Every run of neighbouring parts joined up, the single parts included: a_b_c -> a, b, c, ab, bc, abc.
function partRuns(parts) {
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    for (let j = i; j < parts.length; j += 1) out.push(parts.slice(i, j + 1).join(''));
  }
  return out;
}

// Edit distance, capped: true when a and b differ by at most one insert, delete or change.
function withinOneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1;
    else if (b.length > a.length) j += 1;
    else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// A brand look-alike anywhere in the joined handle ("drawsome", "drawesom", "drawasome").
function looksLikeBrand(joined) {
  for (let len = BRAND.length - 1; len <= BRAND.length + 1; len += 1) {
    for (let at = 0; at + len <= joined.length; at += 1) {
      if (withinOneEdit(joined.slice(at, at + len), BRAND)) return true;
    }
  }
  return false;
}

// handle -> { ok: true, handle } or { ok: false, reason: 'invalid'|'reserved'|'language'|'contact_details'|'lure'|'personal_info' }.
// "taken" is the store's call (it knows the index and the quarantine).
export function validateHandle(input) {
  const handle = typeof input === 'string' ? input.normalize('NFKC').trim().toLowerCase().replace(/^@/, '') : '';
  if (!handleShapeOk(handle)) return { ok: false, reason: 'invalid' };
  // No birth years, ages or phone fragments.
  if ((handle.match(/\d/g) || []).length > 3) return { ok: false, reason: 'invalid' };
  const spaced = handle.replace(/_/g, ' ');
  const joined = handle.replace(/_/g, '');
  const parts = handle.split('_');
  if (scan(spaced).hit || scan(joined).hit) return { ok: false, reason: 'language' };
  // A word split by underscores ("sh_it_face"): every run of neighbouring parts joined up.
  for (let i = 0; i < parts.length; i += 1) {
    for (let j = i + 1; j < parts.length; j += 1) {
      const form = [...parts.slice(0, i), parts.slice(i, j + 1).join(''), ...parts.slice(j + 1)].join(' ');
      if (scan(form).hit) return { ok: false, reason: 'language' };
    }
  }
  const plan = checkPlanText(spaced, { max: 40 });
  if (!plan.ok) {
    if (plan.reason === 'contact_details') return { ok: false, reason: 'contact_details' };
    if (plan.reason === 'lure') return { ok: false, reason: 'lure' };
    return { ok: false, reason: 'language' };
  }
  if (CONTACT_RE.test(spaced) || CONTACT_RE.test(joined)) return { ok: false, reason: 'contact_details' };
  if (CONCERN_RE.test(spaced)) return { ok: false, reason: 'language' };
  if (FRIEND_CODE_SHAPE.test(handle.toUpperCase())) return { ok: false, reason: 'contact_details' };
  if (parts.some((part) => EMAIL_PARTS.has(part))) return { ok: false, reason: 'contact_details' };
  if (parts.some((part) => AGE_PARTS.has(part.replace(/\d+/g, '')) && part.replace(/\d+/g, '') !== '')) return { ok: false, reason: 'lure' };
  // Leet folded ("n4zi" -> "nazi"), one part at a time so a digit never glues two parts.
  const folded = parts.map((part) => foldText(part));
  const runs = partRuns(folded);
  const foldedJoined = folded.join('');
  if (runs.some((run) => HATE_PARTS.has(run)) || HATE_ANYWHERE.some((word) => foldedJoined.includes(word))) return { ok: false, reason: 'language' };
  // An age split over parts ("ten_years_old").
  if (partRuns(parts.map((part) => part.replace(/\d+/g, ''))).some((run) => run !== '' && AGE_PARTS.has(run))) return { ok: false, reason: 'lure' };
  if (isReservedName(spaced) || joined.includes(BRAND) || looksLikeBrand(foldedJoined) || RESERVED_EXACT.has(joined)) return { ok: false, reason: 'reserved' };
  if (RESERVED_HANDLE_WORDS.includes(handle) || parts.some((part) => RESERVED_HANDLE_WORDS.includes(part))) {
    return { ok: false, reason: 'reserved' };
  }
  if (runs.some((run) => SCHOOL_PARTS.has(run))) return { ok: false, reason: 'personal_info' };
  return { ok: true, handle };
}

// Three free, valid suggestions: adjective_noun_NN. rand() -> [0, 1); isFree(handle) -> boolean.
export function suggestHandles(rand = Math.random, isFree = () => true, count = 3) {
  const adjectives = SKETCHBOOK_ADJECTIVES.filter((w) => w.length <= 7);
  const nouns = SKETCHBOOK_NOUNS.filter((w) => w.length <= 7);
  const out = [];
  for (let tries = 0; tries < 80 && out.length < count; tries += 1) {
    const adjective = adjectives[Math.floor(rand() * adjectives.length) % adjectives.length];
    const noun = nouns[Math.floor(rand() * nouns.length) % nouns.length];
    const digits = String(Math.floor(rand() * 90) + 10);
    const candidate = `${adjective}_${noun}_${digits}`;
    if (out.includes(candidate)) continue;
    const checked = validateHandle(candidate);
    if (!checked.ok) continue;
    let free = false;
    try { free = Boolean(isFree(candidate)); } catch { free = false; }
    if (free) out.push(candidate);
  }
  return out;
}

// ---- Text --------------------------------------------------------------------------------------

const TEXT_MAX = { title: TITLE_MAX, caption: CAPTION_MAX, bookTitle: BOOK_TITLE_MAX };

// Personal details the shared text rule does not see (fixer V1-S2): a street address with a
// short street word ("42 Oak St"; the message gate already refuses "Road", "Avenue" and the
// like), a named school ("Lincoln Elementary School", "at Maple Primary", "Lincoln Elementary")
// and a full name after "my name is". Defence in depth: the AI page and name checks still decide.
// A word that is never the name in front of a street or school word.
const NOT_A_NAME = '(?:the|a|an|my|your|ur|our|his|her|their|its|this|that|these|those|some|any|of|on|by|in|at|to|for|from|and|or|with|near|into|onto|over|under|is|was|go|goes|went|new|old|big|little|one|two|three|four|five|six|seven|eight|nine|ten|hours?|minutes?|miles?|days?|weeks?|cars?|houses?|trees?|people|kids|dogs?|cats?)';
const STREET_SHORT = new RegExp(`\\b\\d{1,5}\\s+(?:(?!${NOT_A_NAME}\\b)[a-z]+\\s+){1,3}(?:st|ln|dr|ct|pl|blvd|pkwy|hwy|terrace|crescent|cres)\\b`, 'i');
const SCHOOL_NAMED = [
  new RegExp(`(?<![a-z'’])(?!${NOT_A_NAME}\\b)[a-z]+\\s+(?:elementary|primary|middle|high|junior|grammar|secondary|public|catholic|christian|montessori|prep|preparatory|community|charter)\\s+school\\b`, 'i'),
  new RegExp(`\\b(?:at|go to|goes to|went to|attend|attends|from)\\s+(?:(?!${NOT_A_NAME}\\b)[a-z]+\\s+){1,2}(?:elementary|primary|academy)\\b(?!\\s+[a-z])`, 'i'),
  new RegExp(`(?<![a-z'’])(?!${NOT_A_NAME}\\b)[a-z]+\\s+elementary\\b(?!\\s+[a-z])`, 'i'),
];
const FULL_NAME = new RegExp(`\\bmy\\s+(?:full\\s+|real\\s+)?name\\s+is\\s+[a-z]+\\s+(?!${NOT_A_NAME}\\b|(?:i|im|but|so|because|age|aged)\\b)[a-z]{2,}`, 'i');
function personalDetail(text) {
  const plain = String(text || '').normalize('NFKC');
  return STREET_SHORT.test(plain) || SCHOOL_NAMED.some((re) => re.test(plain)) || FULL_NAME.test(plain);
}

// "secret" naming a thing in a drawing's title (focus fixer V2-S2, tightened in focus round 2
// FV1-S2R): "My Secret Garden", "The Secret Life of Pets", the site's own daily prompt "A secret
// door in your school". The shared lure rule refuses the bare word everywhere, which stays right
// for events and plans. In a sketchbook title or caption the plain word may stay only when:
// - the word right after it is one of SECRET_THINGS, things a drawing can call secret (an
//   allowlist: a new word for talking, meeting, swapping or a pal, "secret note", "secret visit",
//   "secret trade", "secret buddy", is never let through by being missing from a list);
// - nowhere in the text is there a secrecy, only-you, alone, time, meeting, talking, swapping,
//   gift or grown-up cue (SECRET_CUES, SECRET_MARKS, SECRET_TIME): "secret garden, tell no one",
//   "secret garden alone", "secret treehouse tonight", "no one knows secret garden",
//   "secret garden 🤐" stay refused, as they were before the exception;
// - the text with those words softened still passes the lure rule ("secret door, dm me").
// Disguised spellings of "secret" ("s3cret", "se cret", look-alike letters) are never let
// through; the cues are read folded and unmasked too (leet, look-alikes, spaced letters), one to
// four pieces joined ("to night", "no body", "just you and me"). The AI page and name checks
// still read every title and caption.
const SECRET_WORD = /(?<![\p{L}\p{N}])[sS][eE][cC][rR][eE][tT](?![\p{L}\p{N}])/gu;
const SECRET_CLAUSE = /[.,:;!?()[\]{}"“”|/\n]/u;
const words = (list) => new Set(list.trim().split(/\s+/));
const SECRET_THINGS = words(`garden gardens door doors doorway doorways gate gates passage passages passageway passageways
  tunnel tunnels staircase staircases stairs lab labs laboratory lair lairs base bases hideout hideouts castle castles
  kingdom kingdoms island islands forest forests world worlds map maps treasure treasures potion potions spell spells power
  powers ingredient ingredients recipe recipes sauce agent agents weapon weapons level levels identity identities life lives
  santa`);
const SECRET_CUES = words(`
  our ours ourselves us keep keeps keeping kept keepin tell tells telling told share shares shared sharing promise promises
  promised pinky swear swears sworn between whisper whispers whispered hush zip zipit zipped sealed lipsealed mumstheword
  know knows knew known knowing noone nobody nobodys anyone anybody anyones
  alone lonely byyourself onyourown justus onlyus ustwo usonly justyou onlyyou youonly justu onlyu uonly foryou foru
  foryoureyes youreyesonly toyou tou withyou withu withme youandme youandi meandyou uandme meandu younme unme
  tonight tonite tonigh 2nite 2night 2nyt tnite midnight tomorrow tmrw tmr 2morrow 2moro later weekend afterschool afterdark
  afterclass thisevening
  visit visits visiting visited visitor visitors come comes coming meet meets meeting meetings meetup meetups seeyou seeu cya
  hangout hangouts hangingout sleepover sleepovers sneak sneaks sneaking sneaky sneakout pickup bedroom myroom yourroom urroom
  room rooms myhouse yourhouse urhouse myplace yourplace urplace place places spot spots location whereyoulive address
  facetime facetiming videocall call calls calling phone number numbers text texts texting dm dms pm pms inbox message
  messages msg msgs chat chats chatting chatroom convo convos group groups groupchat server servers account accounts app apps
  link links profile profiles username usernames email emails snap snaps snapchat whatsapp discord tiktok insta instagram
  telegram kik signal video videos vid vids cam camera webcam stream code codes password passwords invite invites club clubs
  party parties plan plans
  trade trades trading swap swaps swapping exchange deal deals send sends sending sent pic pics pix photo photos selfie selfies
  gift gifts present presents prize prizes reward rewards free buy pay money cash robux delete deleted deleting private
  privately
  mom moms mum mums mommy mummy mama momma dad dads daddy papa parent parents grownup grownups adult adults teacher teachers
  loveyou loveu luvyou luvu iloveyou xoxo kiss kisses kissing hug hugs hugging cuddle cuddles touch babe baby cutie sweetie
  honey darling friend friends friendship bestie bff buddy buddies pal pals boyfriend girlfriend bf gf crush date dates dating
  admirer lover lovers relationship`);
const SECRET_MARKS = /[🤫🤐🙊🤭🫢🫣😶🔒🔐😉😘😏😚😙💋]|(?<![\p{L}\p{N}])s+h{2,}(?![\p{L}\p{N}])/iu;
const SECRET_TIME = /\b\d{1,2}(?:\s*[:.]\s*\d{2})?\s*(?:am|pm|a\.m|p\.m|o'?\s?clock)\b|\b(?:at|by|around)\s+\d{1,2}\b/;
const wordPieces = (part) => part.toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
function secretCue(text) {
  if (SECRET_MARKS.test(text)) return true;
  for (const reading of new Set([foldForLure(text), unmaskForLure(text)])) {
    if (SECRET_TIME.test(reading)) return true;
    const pieces = wordPieces(reading);
    for (let i = 0; i < pieces.length; i += 1) {
      let joined = '';
      for (let n = i; n < Math.min(pieces.length, i + 4); n += 1) {
        joined += pieces[n];
        if (SECRET_CUES.has(joined)) return true;
      }
    }
  }
  return false;
}
// text (checkEventText's) -> true when every lure in it is a plain "secret" right before a thing.
function onlySecretThings(text) {
  if (secretCue(text)) return false;
  let found = false;
  let blocked = false;
  const softened = text.replace(SECRET_WORD, (word, at) => {
    found = true;
    const [next] = wordPieces(text.slice(at + word.length).split(SECRET_CLAUSE)[0]);
    if (!SECRET_THINGS.has(next)) blocked = true;
    return 'hidden';
  });
  return found && !blocked && lurePattern(benignAnimals(softened)) < 0;
}

// field: 'title' | 'caption' | 'bookTitle'. "" (or only spaces) clears the field.
// -> { ok: true, text } or { ok: false, error: 'language'|'contact_details'|'lure'|'personal_info'|'too_long', field, report }
export function checkSketchbookText(field, input) {
  const max = TEXT_MAX[field] || TITLE_MAX;
  if (typeof input !== 'string') return { ok: false, error: 'bad_text', field, report: false };
  if (!input.trim()) return { ok: true, text: '' };
  if ([...input].length > max * 2) return { ok: false, error: 'too_long', field, report: false };
  let checked = checkPlanText(input, { max });
  if (!checked.ok && checked.reason === 'lure') {
    const plain = checkEventText(input, { max });
    if (plain.ok && onlySecretThings(plain.text)) checked = plain;
  }
  if (checked.ok) return personalDetail(checked.text) ? { ok: false, error: 'personal_info', field, report: false } : { ok: true, text: checked.text };
  const map = { language: 'language', flagged: 'language', contact_details: 'contact_details', lure: 'lure', too_long: 'too_long' };
  if (checked.reason === 'empty') return { ok: true, text: '' };
  return { ok: false, error: map[checked.reason] || 'language', field, report: checked.report === true };
}

// ---- Check keys ----------------------------------------------------------------------------------

export function currentCheckKey(page) {
  return sha256(`${MY_SKETCHBOOK_CHECK_VERSION}\n${page?.image?.sha256 || ''}\n${page?.title || ''}\n${page?.caption || ''}`);
}
export function currentNameKey(book) {
  return sha256(`${MY_SKETCHBOOK_NAME_VERSION}\n${book?.handle || ''}\n${book?.title || ''}`);
}
// The check's public reason for a category (7.4).
export function publicReason(category) {
  if (category === 'person' || category === 'personal_info' || category === 'not_art') return category;
  return 'unsafe';
}
// The image-only block remembered for a picture, or null (personal_info may be re-checked after a text change).
export function imageBlockOf(book, page) {
  const category = book?.blockedImages?.[page?.image?.sha256];
  return category && IMAGE_BLOCK_CATEGORIES.includes(category) ? category : null;
}

// ---- Shapes ----------------------------------------------------------------------------------------

export function emptyCheck() {
  return { state: 'none', key: null, reason: null, category: null, by: null, model: null, at: null, tries: 0, retryAt: null, firstAt: null, reportedKey: null };
}

function normalizeCheck(raw) {
  const c = plainObject(raw);
  const state = CHECK_STATES.includes(c.state) ? c.state : 'none';
  const category = CHECK_CATEGORIES.includes(c.category) ? c.category : null;
  let reason = null;
  if (state === 'blocked') reason = typeof c.reason === 'string' && ['person', 'personal_info', 'not_art', 'unsafe'].includes(c.reason) ? c.reason : publicReason(category);
  if (state === 'unavailable') reason = UNAVAILABLE_REASONS.has(c.reason) ? c.reason : 'provider';
  return {
    state,
    key: typeof c.key === 'string' && SHA_RE.test(c.key) ? c.key : null,
    reason,
    category,
    by: c.by === 'admin' ? 'admin' : c.by === 'check' ? 'check' : null,
    model: str(c.model, 80) || null,
    at: num(c.at),
    tries: posInt(c.tries),
    retryAt: num(c.retryAt),
    firstAt: num(c.firstAt),
    reportedKey: typeof c.reportedKey === 'string' && SHA_RE.test(c.reportedKey) ? c.reportedKey : null,
  };
}

function normalizeReporters(raw, limit = 50) {
  const out = {};
  const entries = Object.entries(plainObject(raw))
    .filter(([hash, at]) => /^[a-f0-9]{16,64}$/.test(hash) && Number.isFinite(Number(at)))
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, limit);
  for (const [hash, at] of entries) out[hash] = Number(at);
  return out;
}

function normalizeDims(value) {
  return Array.isArray(value) && value.length === 2 && value.every((n) => Number.isSafeInteger(n) && n > 0 && n <= 8192) ? [value[0], value[1]] : null;
}

export function normalizePage(raw) {
  const p = plainObject(raw);
  if (!PAGE_ID_RE.test(String(p.id || ''))) return null;
  const image = plainObject(p.image);
  if (!IMAGE_ID_RE.test(String(image.id || '')) || !SHA_RE.test(String(image.sha256 || ''))) return null;
  const variants = {};
  for (const v of VARIANTS) {
    const dims = normalizeDims(plainObject(image.variants)[v]);
    if (!dims) return null;
    variants[v] = dims;
  }
  const moderation = plainObject(p.moderation);
  return {
    id: p.id,
    kind: p.kind === 'art' ? 'art' : 'upload',
    source: { artId: ART_ID_RE.test(String(plainObject(p.source).artId || '')) ? p.source.artId : null },
    image: {
      id: image.id, sha256: image.sha256,
      w: variants.full[0], h: variants.full[1],
      bytes: posInt(image.bytes),
      variants,
    },
    title: str(p.title, TITLE_MAX),
    caption: str(p.caption, CAPTION_MAX),
    visibility: p.visibility === 'public' ? 'public' : 'private',
    check: normalizeCheck(p.check),
    moderation: {
      hidden: moderation.hidden === true,
      held: moderation.held === true,
      at: num(moderation.at),
      reporters: normalizeReporters(moderation.reporters),
    },
    createdAt: num(p.createdAt, 0),
    updatedAt: num(p.updatedAt, 0),
  };
}

export function emptyNameCheck() {
  return { state: 'none', key: null, reason: null, category: null, model: null, at: null, tries: 0, retryAt: null, firstAt: null };
}

// A parsed book file -> a clean book, or null when it is not one. Unknown keys are dropped.
export function normalizeBook(raw, { maxPages = DEFAULT_MAX_PAGES } = {}) {
  const b = plainObject(raw);
  if (!BOOK_ID_RE.test(String(b.bookId || '')) || typeof b.profileId !== 'string' || !b.profileId || b.profileId.length > 64) return null;
  const pages = [];
  const seen = new Set();
  for (const entry of Array.isArray(b.pages) ? b.pages : []) {
    const page = normalizePage(entry);
    if (!page || seen.has(page.id) || seen.has(`img:${page.image.id}`)) continue;
    seen.add(page.id);
    seen.add(`img:${page.image.id}`);
    pages.push(page);
    if (pages.length >= maxPages) break;
  }
  const consent = plainObject(b.consent);
  const name = normalizeCheck(b.nameCheck);
  const blockedImages = {};
  for (const [hash, category] of Object.entries(plainObject(b.blockedImages))) {
    if (SHA_RE.test(hash) && IMAGE_BLOCK_CATEGORIES.concat(['personal_info']).includes(category)) blockedImages[hash] = category;
  }
  const blockedNames = {};
  for (const [key, category] of Object.entries(plainObject(b.blockedNames))) {
    if (SHA_RE.test(key) && CHECK_CATEGORIES.includes(category)) blockedNames[key] = category;
  }
  const uploads = plainObject(b.uploads);
  const handle = typeof b.handle === 'string' && handleShapeOk(b.handle) ? b.handle : null;
  return {
    version: 1,
    bookId: b.bookId,
    profileId: b.profileId,
    handle,
    handleSetAt: num(b.handleSetAt),
    handleChangeFree: b.handleChangeFree === true,
    title: str(b.title, BOOK_TITLE_MAX),
    consent: consent.v === MY_SKETCHBOOK_CONSENT_VERSION && Number.isFinite(Number(consent.at)) ? { v: consent.v, at: Number(consent.at) } : null,
    showInktober: b.showInktober === true,
    hidden: b.hidden === true,
    nameCheck: {
      state: name.state, key: name.key, reason: name.reason, category: name.category, model: name.model,
      at: name.at, tries: name.tries, retryAt: name.retryAt, firstAt: name.firstAt,
    },
    blockedNames,
    uploads: /^\d{4}-\d{2}-\d{2}$/.test(String(uploads.day || '')) ? { day: uploads.day, count: posInt(uploads.count) } : { day: '', count: 0 },
    reporters: normalizeReporters(b.reporters),
    createdAt: num(b.createdAt, 0),
    updatedAt: num(b.updatedAt, 0),
    blockedImages,
    pages,
  };
}

// ---- The one access predicate (8.1) ------------------------------------------------------------------

// true only when a visitor may see this page now
export function pageIsLive(book, page, { checkConfigured, isBlocked }) {
  let blocked = true;
  try { blocked = book ? Boolean(isBlocked(book.profileId)) : true; } catch { blocked = true; }
  return Boolean(
    book && page &&
    book.handle &&                        // a claimed handle
    book.consent && book.consent.v &&     // the public confirmation was given
    !book.hidden &&                       // moderator hid the whole book
    !blocked &&                           // account blocked by a moderator
    checkConfigured &&                    // no checker -> nothing is public (fail closed)
    book.nameCheck.state === 'passed' &&  // handle + title passed the name check (7.8)
    book.nameCheck.key === currentNameKey(book) &&
    page.visibility === 'public' &&
    page.check.state === 'passed' &&
    page.check.key === currentCheckKey(page) &&
    !page.moderation.hidden &&
    !page.moderation.held
  );
}
export function bookIsVisible(book, ctx) {
  return Boolean(book) && book.pages.some((p) => pageIsLive(book, p, ctx));
}
// Live pages in book order with their public numbers (1-based).
export function livePages(book, ctx) {
  if (!book) return [];
  const out = [];
  for (const page of book.pages) if (pageIsLive(book, page, ctx)) out.push({ page, n: out.length + 1 });
  return out;
}

// ---- Views ---------------------------------------------------------------------------------------------

function iso(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}
function monthOf(ms) {
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 7) : '';
}

// What the owner is told about a page's check (7.5): the state for the CURRENT text and picture.
export function ownerCheckView(book, page, { checkConfigured = true } = {}) {
  const imageBlock = imageBlockOf(book, page);
  if (imageBlock && !(page.check.by === 'admin' && page.check.state === 'passed' && page.check.key === currentCheckKey(page))) {
    return { state: 'blocked', reason: publicReason(imageBlock), retryAt: null };
  }
  const current = page.check.key === currentCheckKey(page);
  let state = page.check.state;
  if (!current && state !== 'pending' && state !== 'unavailable') state = 'none';
  if (state === 'blocked') return { state, reason: page.check.reason || publicReason(page.check.category), retryAt: null };
  if (state === 'unavailable') {
    return { state, reason: checkConfigured ? (page.check.reason || 'provider') : 'off', retryAt: iso(page.check.retryAt) };
  }
  return { state, reason: null, retryAt: null };
}

export function ownerNameCheckView(book) {
  const c = book.nameCheck;
  const current = c.key === currentNameKey(book);
  if (book.handle && book.blockedNames?.[currentNameKey(book)]) return { state: 'blocked', reason: 'personal_info', retryAt: null };
  let state = c.state;
  if (!current && state !== 'pending' && state !== 'unavailable') state = 'none';
  if (state === 'blocked') return { state, reason: c.reason || publicReason(c.category), retryAt: null };
  if (state === 'unavailable') return { state, reason: c.reason || 'provider', retryAt: iso(c.retryAt) };
  return { state, reason: null, retryAt: null };
}

export function ownerPageView(book, page, ctx = {}, publicNumber = null) {
  const live = pageIsLive(book, page, ctx);
  return {
    id: page.id,
    position: book.pages.indexOf(page) + 1,
    kind: page.kind,
    title: page.title,
    caption: page.caption,
    w: page.image.w,
    h: page.image.h,
    bytes: page.image.bytes,
    createdAt: iso(page.createdAt),
    updatedAt: iso(page.updatedAt),
    visibility: page.visibility,
    check: ownerCheckView(book, page, ctx),
    moderation: { hidden: page.moderation.hidden, held: page.moderation.held },
    live,
    publicNumber: live ? publicNumber : null,
  };
}

export function bookBytes(book) {
  return (book?.pages || []).reduce((n, p) => n + (p.image.bytes || 0), 0);
}

// limits: { maxPages, maxBytes, uploadsPerDay, today }
export function ownerBookView(book, ctx = {}, { limits = {}, inktoberAvailable = false, siteOrigin = 'https://drawesome.art', publicPages = false } = {}) {
  const numbers = new Map(livePages(book, ctx).map(({ page, n }) => [page.id, n]));
  const today = limits.today || '';
  return {
    handle: book.handle,
    title: book.title,
    consent: Boolean(book.consent),
    showInktober: book.showInktober,
    inktoberAvailable: Boolean(inktoberAvailable),
    hidden: book.hidden,
    nameCheck: ownerNameCheckView(book),
    shareUrl: book.handle ? istUrl(book.handle, null, siteOrigin) : null,
    livePages: numbers.size,
    pages: book.pages.map((page) => ownerPageView(book, page, ctx, numbers.get(page.id) ?? null)),
    limits: {
      maxPages: limits.maxPages ?? DEFAULT_MAX_PAGES,
      maxBytes: limits.maxBytes ?? 0,
      usedBytes: bookBytes(book),
      uploadsPerDay: limits.uploadsPerDay ?? 0,
      uploadsToday: book.uploads.day === today ? book.uploads.count : 0,
    },
    publicPages: Boolean(publicPages),
  };
}

// The view for an account that never started a book (nothing is written by a GET).
export function emptyOwnerBook({ limits = {}, publicPages = false } = {}) {
  return {
    handle: null, title: '', consent: false, showInktober: false, inktoberAvailable: false, hidden: false,
    nameCheck: { state: 'none', reason: null, retryAt: null }, shareUrl: null, livePages: 0, pages: [],
    limits: { maxPages: limits.maxPages ?? DEFAULT_MAX_PAGES, maxBytes: limits.maxBytes ?? 0, usedBytes: 0, uploadsPerDay: limits.uploadsPerDay ?? 0, uploadsToday: 0 },
    publicPages: Boolean(publicPages),
  };
}

export function publicBookView(book, ctx, { inktober = null, siteOrigin = 'https://drawesome.art' } = {}) {
  return {
    handle: book.handle,
    title: book.title,
    pages: livePages(book, ctx).length,
    inktober: inktober && typeof inktober.url === 'string' ? { url: inktober.url } : null,
    shareUrl: istUrl(book.handle, null, siteOrigin),
  };
}

export function publicPageView(page, n) {
  const base = `/api/sketchbook/img/${page.image.id}`;
  return {
    id: page.id,
    n,
    title: page.title,
    caption: page.caption,
    w: page.image.w,
    h: page.image.h,
    kind: page.kind,
    month: monthOf(page.createdAt),
    src: Object.fromEntries(PUBLIC_VARIANTS.map((v) => [v, `${base}/${v}`])),
  };
}

export function adminPageView(book, page, ctx = {}) {
  const numbers = new Map(livePages(book, ctx).map(({ page: p, n }) => [p.id, n]));
  const view = ownerPageView(book, page, ctx, numbers.get(page.id) ?? null);
  return {
    ...view,
    check: { ...view.check, model: page.check.model, at: iso(page.check.at), by: page.check.by, category: page.check.category },
    handle: book.handle,
    bookId: book.bookId,
    bookHidden: book.hidden,
    reports: Object.keys(page.moderation.reporters || {}).length,
    userKey: userKeyFor(book.profileId),
  };
}

// The full new order, or null unless `ids` is a permutation of every page id.
export function applyOrder(pages, ids) {
  if (!Array.isArray(ids) || ids.length !== pages.length) return null;
  const byId = new Map(pages.map((p) => [p.id, p]));
  if (byId.size !== pages.length) return null;
  const seen = new Set();
  const out = [];
  for (const id of ids) {
    if (typeof id !== 'string' || seen.has(id) || !byId.has(id)) return null;
    seen.add(id);
    out.push(byId.get(id));
  }
  return out;
}
