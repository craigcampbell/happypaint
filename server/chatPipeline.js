// The room chat pipeline (chat spec 5.2): one typed message from the WebSocket thread to delivery, whenever the site
// state is not `legacy` (the gate is on, or the AI check is configured). server.js keeps today's path, unchanged, for
// `legacy`, and hands everything else to submit() here:
//
//   4.  a cool-off on any of the sender's keys (server/chatCoolOffs.js), then the pre-gate limiter;
//   5.  the message is cut to CHAT_MAX characters;
//   6.  it joins the sender's queue (at most CHAT_IN_FLIGHT waiting, CHAT_IN_FLIGHT_ROUND in a live Draw & Guess
//       round; one more is handed back as `busy`);
//   7.  the line is cleaned first (cleanMessage: the text the room will receive, before any mask); the gate, in its
//       worker (server/chatGate.js), reads a mention-aware copy of that clean text (chatGateInput) and the clean text
//       itself, and returns the masked and the clean text; a private room delivers the clean text only while the AI
//       check runs;
//   8.  public rooms mask friend codes and private room codes (hooks.maskPublic, maskPrivateCodes);
//   9.  the Draw & Guess intercept (on the gate's clean text, before the masks) and the flood guard run as soon as the
//       gate answers, so a correct guess is scored at once even while the sender's earlier lines are still being checked;
//   10. the AI check (hooks.check), only in the `checked` state;
//   11. finished messages are released in the order the sender sent them: delivered (hooks.deliver), refused or
//       handed back (hooks.settle), with their side effects (hooks.refused, hooks.delivered).
//
// Nothing here is delivered without at least the gate: a gate that cannot answer refuses the message as `resting`, a
// check that fails hands it back, and a check that finds the site on the strict filters delivers the masked text.
//
// Also here, because the pipeline is their only user: the mention-aware gate input, the private-code mask, the
// author key on report lines, and the erasure and expiry of room chat report snapshots. Pure apart from node:crypto.
import { createHash } from 'node:crypto';
import { CHAT_IN_FLIGHT, CHAT_IN_FLIGHT_ROUND, CHAT_MAX } from '../src/data/chatCheck.js';
import { CHAT_GATE_REFUSALS } from './chatCoolOffs.js';
import { DOT_CLASS } from './lookalikes.js';
import { AT_GLUE, addressShapedName, cleanMessage, contactDetail, looselyShapedName, providerShapedName } from './messageGate.js';

// The pre-gate limiter (5.2 step 4): it bounds the gate's work before anything async. Generous on purpose, so the
// flood guard (8 per 10 s per socket, 20 in a live round) still decides normal pacing, and a school class behind one
// address, 25 to 30 children across a few rooms, never meets the per-address figure.
export const CHAT_PRE_GATE = Object.freeze({
  sender: Object.freeze({ max: 30, windowMs: 10_000 }),
  ip: Object.freeze({ max: 150, windowMs: 10_000 }),
});

// ---- Per-sender ordered release -------------------------------------------------------------------------------------

// Each sender's messages run at once but are released in the order they were sent: a fast verdict on a later line
// waits for the slower one before it. `add` returns false (busy) when the sender already has `cap` waiting.
export function createOrderedRelease({ onError = () => {} } = {}) {
  const senders = new Map(); // key -> [{ done, outcome, release }], deleted when empty

  function drain(key) {
    const queue = senders.get(key);
    while (queue && queue.length && queue[0].done) {
      const item = queue.shift();
      try { item.release(item.outcome); } catch (err) { onError(err); }
    }
    if (queue && !queue.length && senders.get(key) === queue) senders.delete(key);
  }

  function add(key, cap, work, release) {
    let queue = senders.get(key);
    if (queue && queue.length >= cap) return false;
    if (!queue) {
      queue = [];
      senders.set(key, queue);
    }
    const item = { done: false, outcome: null, release };
    queue.push(item);
    let pending;
    try { pending = Promise.resolve(work()); } catch (err) { pending = Promise.reject(err); }
    pending
      .then((outcome) => { item.outcome = outcome && typeof outcome === 'object' ? outcome : { error: new Error('no outcome') }; },
        (err) => { item.outcome = { error: err }; })
      .finally(() => { item.done = true; drain(key); });
    return true;
  }

  return { add, inFlight: (key) => senders.get(key)?.length || 0, senders: () => senders.size };
}

// ---- The gate's room-chat adaptations -------------------------------------------------------------------------------

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The names an @mention may use (5.2 step 7a, with focus round 1's two additions): every display name the room has
// seen (`seen`: earlier chat authors, the inbox's away members) and every one present now (`present`: the people in
// the room and its visible paint bots, "Pip the bot" from room bots and Messy Bots alike), plus, for those present,
// the first word of a multi-word name ("@Crispy" for "Crispy Lynx", "@Pip" for "Pip the bot"). Bots never get a
// mention notification: these names only keep an @mention from reading as an @handle.
export function chatMentionNames({ present = [], seen = [] } = {}) {
  const names = new Set();
  const tidy = (name) => String(name ?? '').trim();
  for (const name of [...present, ...seen]) if (tidy(name)) names.add(tidy(name));
  for (const name of present) {
    const whole = tidy(name);
    const first = whole.split(/\s+/)[0];
    if (first && first !== whole) names.add(first);
  }
  // The first word of a name the room has seen (someone who left) only when it is no mention at all, a word an @ turns into
  // an address or an email provider ("Gmail Pal", "Hotmail Kid"): chatGateInput never reads it, so it only keeps "@Gmail come
  // look" from counting after that friend left, as it does not count while they are here (focus round 7, FV6-6: a provider
  // after a bare @ counts when nobody of that name was here).
  for (const name of seen) {
    const whole = tidy(name);
    const first = whole.split(/\s+/)[0];
    if (first && first !== whole && !mentionable(first)) names.add(first);
  }
  return [...names];
}

// What the gate reads (5.2 step 7a): the line with the `@` dropped from every @name whose name is the display name of
// someone the room has seen, so a mention is not read as an @handle (the gate's `at` contact rule). The match is the
// whole-token rule of nameMentioned in server.js ("@sam" is not "@sam22"), longest names first ("@bob the builder"
// before "@bob"). Every other @word still reaches the gate as typed, and is refused as a contact detail.
// Only an @ that starts a word is dropped (the left edge of AT_WORD in server/chatGateWorker.js), and only before a name
// that ends there: never the @ inside an email ("sam@hotmail.co.uk" while a "Hotmail Kid" is here) and never before a
// name that runs on into a domain ("@proton.me", "@lilyart\u16EBcom": a full-stop look-alike counts as a dot), so an
// address always reaches the gate with its @ (focus round 2, N1).
// The pipeline passes the CLEAN line (cleanMessage), the text the room will receive, so an invisible character or a
// letter symbol that cleaning removes or folds cannot make a glued @ look like a word start (focus round 3, F2-1). What
// glues an @ to its left is the gate's AT_GLUE (server/messageGate.js: a letter, digit, mark, format character, "_",
// ".", "%", "+" or "-", or a letter or digit and one or two other symbols an email's name part holds: "lily~@mac").
// A name only excuses the bare @handle rule (focus round 5, orchestrator decision): a name that an @ turns into an
// address or an email provider, read on the gate's folded reading (server/lookalikes.js), is never a mention, so "kid
// @proton.me", "lily @nova.ninja", "@lily.art", "@Gmail Pal", "@Gma\u0456l" and "@H0tmail" always reach the gate with
// their @ (addressShapedName, providerShapedName). Nor is a name with a letter the fold does not know that, read as any
// letter or a dot, could be a provider or an address ("Gmai\u1C5B Pal": looselyShapedName in server/messageGate.js), so a
// look-alike letter the fold does not know cannot excuse an address either (focus round 6, FV5-2; focus round 7, FV6-3,
// which also gave back "xX\u0394rkXx", "\u039Blex" and "Neo\u0416": FV6-5). Other names, dotted or not, are mentions ("@A.J",
// "@Mr.Bean", "@Dr.Who": focus round 4, R3-1). The gate then also reads the delivered text itself with every rule but the @handle one (gateChatLine in
// server/chatGateWorker.js).
// A name runs on into a domain when a ".", "%", "+", "-" or an Arabic-Indic zero and a letter follow it ("@proton.me").
// After any other full-stop look-alike it runs on only when the name, the dot and what follows make an address
// ("@lilyart\u16EBcom"): Chinese and Japanese put no space after their full stop, so "@\u5C0F\u660E\u3002\u4F60\u597D" and "@Sakura\u30FBhi" are
// mentions (focus round 6, FV5-8).
const MENTION_BEFORE = `(?<!${AT_GLUE})`;
const MENTION_AFTER = `(?![\\p{L}\\p{N}\\p{M}\\p{Cf}_]|[%+\\-.\\u0660\\u06F0][\\p{L}\\p{N}\\p{M}\\p{Cf}])`;
const OTHER_DOT_AFTER = new RegExp(`^[${DOT_CLASS}][\\p{L}\\p{N}\\p{M}\\p{Cf}]`, 'u');
const runsOn = (name, rest) => OTHER_DOT_AFTER.test(rest)
  && addressShapedName(`${name}${/^\S*/u.exec(rest)[0].replace(/[^\p{L}\p{N}\p{M}]+$/u, '')}`);
const mentionable = (name) => !addressShapedName(name) && !providerShapedName(name) && !looselyShapedName(name);
// The room's names an @ in `line` may name, lower-cased (the match is case-insensitive), longest first. `keep` judges each
// display name as it is written, every spelling that lower-cases alike, since lower-casing can change how a letter reads
// (a Greek capital upsilon prints as Y, its small letter as u: "\u1F5Fa\u0267oo" could be yahoo, "\u1F57a\u0267oo" could not; focus
// round 7, found by the round-6 tester's soak).
const namesIn = (line, names, keep = () => true) => {
  const lower = line.toLowerCase();
  const spellings = new Map();
  for (const name of names || []) {
    const tidy = String(name ?? '').trim();
    if (!tidy) continue;
    const key = tidy.toLowerCase();
    if (!spellings.has(key)) spellings.set(key, []);
    spellings.get(key).push(tidy);
  }
  return [...spellings.entries()].filter(([key, all]) => lower.includes(`@${key}`) && all.every((name) => keep(name)))
    .map(([key]) => key)
    .sort((a, b) => b.length - a.length);
};
// Each @name of `name` in `line` that is a mention, replaced by `by(match)`.
const replaceMentions = (line, name, by) => line.replace(new RegExp(`${MENTION_BEFORE}@(${escapeRe(name)})${MENTION_AFTER}`, 'giu'),
  (match, kept, offset, whole) => (runsOn(kept, whole.slice(offset + match.length)) ? match : by(kept)));
export function chatGateInput(text, names) {
  const line = String(text ?? '');
  if (!line.includes('@')) return line;
  let out = line;
  for (const name of namesIn(line, names, mentionable)) out = replaceMentions(out, name, (kept) => kept);
  return out;
}
// What the gate counts a contact refusal on (focus round 5, orchestrator decision): the line without each @name of
// someone the room has seen, mentionable or not (the same whole-token match as chatGateInput, the @ and the name both
// taken out). A line refused only because a friend's name is domain- or provider-shaped ("write to sam @lily.art" with a
// "lily.art" here, "@Gmail come look" with a "Gmail Pal") is still refused, but when this rest of the line is no contact
// talk it counts toward neither the cool-off nor the signals report (gateChatLine's `forCount`), so a child is never
// paused for mentioning a friend with an odd name. "@Gmail Pal email me" and "write to sam @gmail dot com" still count.
// A friend's name typed without an @ is read the same way when the gate reads that name on its own as a contact detail
// ("lilyartdotcom", "Sam at Gmail") or an @ would turn it into an address ("lily.art"): each whole-word occurrence becomes the
// plain word "Pal" here, so "lilyartdotcom look" with a "lilyartdotcom" in the room is refused but not counted (focus round 9,
// FV8V-3). A name that is no contact detail on its own stays as typed: "sam at gee mail" with a "Gee Mail" here, and "sam at
// lilyart dot com" with a "Sam" here, still count.
export function chatNamesRemoved(text, names) {
  let out = String(text ?? '');
  if (out.includes('@')) for (const name of namesIn(out, names)) out = replaceMentions(out, name, () => ' ');
  for (const name of bareContactNamesIn(out, names)) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_@])${escapeRe(name)}(?![\\p{L}\\p{N}\\p{M}_])`, 'giu'), 'Pal');
  return out;
}
// Whether the gate reads a display name, on its own, as a contact detail or as an address after an @ (kept for the last 1,000
// names: a room's names come back on every line).
const contactNames = new Map();
function contactShapedName(name) {
  let shaped = contactNames.get(name);
  if (shaped === undefined) {
    const clean = cleanMessage(name);
    shaped = Boolean(clean) && (contactDetail(clean) !== null || addressShapedName(clean));
    if (contactNames.size >= 1000) contactNames.delete(contactNames.keys().next().value);
    contactNames.set(name, shaped);
  }
  return shaped;
}
// The room's names that `line` holds as typed (case-insensitive) and that are contact-shaped in every spelling, lower-cased,
// longest first.
function bareContactNamesIn(line, names) {
  const lower = line.toLowerCase();
  const spellings = new Map();
  for (const name of names || []) {
    const tidy = String(name ?? '').trim();
    if (!tidy || !lower.includes(tidy.toLowerCase())) continue;
    const key = tidy.toLowerCase();
    if (!spellings.has(key)) spellings.set(key, []);
    spellings.get(key).push(tidy);
  }
  return [...spellings.entries()].filter(([, all]) => all.every(contactShapedName)).map(([key]) => key).sort((a, b) => b.length - a.length);
}

// A private room's code in public chat (5.9): every 6- or 8-symbol token from the room-code alphabet
// (ABCDEFGHJKLMNPQRSTUVWXYZ23456789, either case) is masked (a) when its upper-cased form is the code of a private
// room (the set server.js keeps, filled at boot by the scan and kept current), or (b) when it is written in ALL CAPS
// with at least one letter and at least one digit (2 to 9), as the studio shows a code: rule (b) only covers a code
// copied as shown during the boot scan's window or before its room exists. A word never has a digit, so shouting
// ("PLEASE help me", "HAHAHA") is left alone (focus round 1, owner decision D4), while an existing letters-only code
// is still masked by (a) in any case. A speed bump, not a wall: spacing, spelling, drawing or a new code without a
// digit get around it.
export const CHAT_CODE_TOKEN = /(?<![A-Za-z0-9])(?:[A-HJ-NP-Za-hj-np-z2-9]{6}|[A-HJ-NP-Za-hj-np-z2-9]{8})(?![A-Za-z0-9])/g;
export function maskPrivateCodes(text, privateCodes) {
  return String(text ?? '').replace(CHAT_CODE_TOKEN, (token) => {
    const upper = token.toUpperCase();
    const shown = token === upper && /[A-Z]/.test(token) && /[2-9]/.test(token);
    return shown || privateCodes?.has?.(upper) ? '*'.repeat(token.length) : token;
  });
}

// ---- Report lines: the author key, erasure and expiry ---------------------------------------------------------------

const DELETED = '[deleted account]';

// `k` on a report's context line: a salted hash of the line author's profile id, so account deletion can rename every
// line that account wrote (not only the sender's). Never sent to a room.
export function chatAuthorKey(profileId) {
  return profileId ? createHash('sha256').update(`chat-author:${profileId}`).digest('hex').slice(0, 16) : null;
}

// Account deletion: in room chat reports (`kind: 'chat'`), the account's sender key and the name on every context line
// it wrote become `[deleted account]`. The reported text stays until the snapshot expires (expireChatReports), like a
// friend-message report's. Legacy room reports carry no author key, so their names leave only through that expiry.
// `senderKey` is the account's key as the block list writes it (server.js sanitizes it). Returns how many reports
// changed.
export function scrubChatReports(reports, profileId, senderKey = `pb:${profileId}`) {
  if (!profileId) return 0;
  const keys = new Set([`pb:${profileId}`, senderKey]);
  const author = chatAuthorKey(profileId);
  let changed = 0;
  for (const report of Array.isArray(reports) ? reports : []) {
    if (report?.kind !== 'chat') continue;
    let touched = false;
    const sender = report.chat?.sender;
    if (sender && keys.has(sender.key)) {
      report.chat.sender = { key: null, name: DELETED };
      touched = true;
    }
    for (const line of Array.isArray(report.chatContext) ? report.chatContext : []) {
      if (line && line.k === author) {
        line.name = DELETED;
        delete line.k;
        touched = true;
      }
    }
    if (touched) changed += 1;
  }
  return changed;
}

// Account deletion in a room's chat buffer (live `room.chat` or a persisted room file's `chat`): every line whose
// author key `k` is the account's, or whose sender id is one of `sessionIds` (the account's live sockets), gets
// `[deleted]` for its name and text, loses its doodle and its `k`; reply quotes of those lines are redacted too.
// `onDoodle(id)` is called for each doodle reference removed. Returns how many lines changed.
export function redactRoomChatAuthor(chat, profileId, { sessionIds = null, onDoodle = null } = {}) {
  if (!Array.isArray(chat)) return 0;
  const author = chatAuthorKey(profileId);
  const ids = new Set();
  let changed = 0;
  for (const line of chat) {
    if (!line || typeof line !== 'object') continue;
    const mine = (author && line.k === author) || (sessionIds && line.user && sessionIds.has(line.user.id));
    if (!mine) continue;
    let touched = false;
    if (line.user && line.user.name !== '[deleted]') { line.user.name = '[deleted]'; touched = true; }
    if (line.message !== '[deleted]') { line.message = '[deleted]'; touched = true; }
    if (line.doodle) { onDoodle?.(line.doodle); delete line.doodle; touched = true; }
    if ('k' in line) { delete line.k; touched = true; }
    if (line.id != null) ids.add(line.id);
    if (touched) changed += 1;
  }
  // Replies embed a value copy of the quoted name and snippet: redact those copies too.
  for (const line of chat) {
    if (line?.replyTo && ids.has(line.replyTo.id) && (line.replyTo.name !== '[deleted]' || line.replyTo.snippet !== '[deleted]')) {
      line.replyTo = { id: line.replyTo.id, name: '[deleted]', snippet: '[deleted]' };
      changed += 1;
    }
  }
  return changed;
}

// Empty the snapshot (names, messages, doodle images) of room chat reports and of legacy room reports (no `kind`)
// filed before `cutoff`. The row, its reason and status stay, with `snapshotExpired: true`. Friend-message reports
// (`kind: 'dm'`) are left to expireMessageReports in server/messages.js. Returns how many reports changed.
export function expireChatReports(reports, cutoff) {
  let changed = 0;
  for (const report of Array.isArray(reports) ? reports : []) {
    if (!report || (report.kind !== undefined && report.kind !== 'chat')) continue;
    if (!(report.ts < cutoff) || !Array.isArray(report.chatContext) || !report.chatContext.length) continue;
    report.chatContext = [];
    report.snapshotExpired = true;
    changed += 1;
  }
  return changed;
}

// ---- The pipeline ---------------------------------------------------------------------------------------------------

// createChatPipeline({ gate, coolOffs, rateOk, hooks, log }).submit(msg)
//
// msg: { room, roomId, user, clientId, text, cleanDoodle, data, state: { mode: 'checked' | 'filters', reason } }.
// submit() adds `keys` (the sender's keys) and `message` (the cut text) to it.
//
// hooks (server.js provides them):
//   senderKeys(user)              the sender's cool-off keys (pb:, dev:, or ip: as the last resort)
//   roomNames(room)               display names the room has seen, for the mention-aware gate input
//   isPublic(room)                kid_safe and artist rooms
//   maskPublic(text, room)        the friend-code and private-code masks of public rooms
//   liveRound(room)               a Draw & Guess round is being played
//   intercept(msg, text)          'correct' | 'spoiler' (swallowed) | 'gone' (the room went away) | null
//   flood(msg)                    false when the flood guard refuses the message
//   check(room, user, text, info) the AI check (step 8 of the work breakdown; absent until then)
//   deliver(msg, text, outcome)   { entry, sender } once delivered, or { dropped: 'gone' | 'muted' }
//   settle(msg, outcome, reason, msgId)   tells the sender (chat_settled, or what an old bundle understands)
//   refused(msg, outcome)         the audit line, reports and alerts of a refusal
//   delivered(msg, entry, outcome) reports, alerts and the support note after a delivery
//   coolOffStarted(msg, started, reason)  a refusal just paused this sender
//
// Outcomes a message settles with:
//   { refused: reason, by?: 'gate' | 'check', gate?, clean?, check? }   not sent
//   { givenBack: 'unchecked' | 'unclear' | 'busy' }                      handed back, never delivered
//   { deliver: text, gate, check? | unchecked? }                         delivered
//   { swallowed: 'correct' | 'spoiler' }                                 a Draw & Guess guess: never shown
//   { drop: 'too_long' | 'empty_message' | 'gone' }
export function createChatPipeline({ gate, coolOffs = null, rateOk = () => true, hooks, log = console } = {}) {
  const logError = (err) => {
    try { (log.error || console.error).call(log, `[chat] pipeline error: ${err?.message || err}`); } catch { /* never throws */ }
  };
  const order = createOrderedRelease({ onError: logError });

  function submit(msg) {
    const { room, user } = msg;
    msg.keys = hooks.senderKeys(user);
    // 4. A cool-off, in every state and before the gate: a sender paused for hanging the gate worker never reaches it
    // again, and a sender paused for hate stays paused when the site moves to the strict filters.
    if (coolOffs?.coolingOff(msg.keys)) return hooks.settle(msg, 'refused', 'cooling_off');
    if (!rateOk(`chatpre:${user.id}`, CHAT_PRE_GATE.sender.max, CHAT_PRE_GATE.sender.windowMs)
      || !rateOk(`chatpre-ip:${user.ip}`, CHAT_PRE_GATE.ip.max, CHAT_PRE_GATE.ip.windowMs)) {
      return hooks.settle(msg, 'refused', 'slow_down');
    }
    // 5.
    msg.message = String(msg.text ?? '').slice(0, CHAT_MAX);
    // 6.
    const cap = hooks.liveRound?.(room) ? CHAT_IN_FLIGHT_ROUND : CHAT_IN_FLIGHT;
    if (!order.add(user, cap, () => work(msg), (outcome) => release(msg, outcome))) {
      hooks.settle(msg, 'given_back', 'busy');
    }
    return undefined;
  }

  async function work(msg) {
    const { room, user, message, state } = msg;
    const checking = state?.mode === 'checked' && typeof hooks.check === 'function';
    const publicRoom = Boolean(hooks.isPublic(room));
    const hasText = message.trim().length > 0;
    // `strict` is what the strict filters deliver (null: they refuse it); `checked` is what a verdict of the AI check
    // delivers. A doodle with no text has nothing for either to read (D27).
    let strict = '';
    let checked = '';
    let gateVerdict = null;
    let clean = '';
    if (hasText) {
      // 7. Mentions are read on the text the room will receive, and the gate judges that same text (F2-1).
      const said = cleanMessage(message);
      const names = hooks.roomNames(room);
      const out = await gate.run({ text: said, forGate: chatGateInput(said, names), forCount: chatNamesRemoved(said, names), keys: msg.keys });
      if (!out || out.resting) return { refused: 'resting', why: out?.why || 'gate_failed' };
      const verdict = out.verdict;
      clean = out.clean || '';
      if (!verdict?.ok) {
        if (verdict?.error === 'too_long' || verdict?.error === 'empty_message') return { drop: verdict.error };
        // A spaced-out mild word ("d a m n") is the gate's only refusal that comes from mild words. A private room
        // delivers it, cleaned, while the AI check runs (today's private rooms do not mask mild words); the strict
        // filters refuse it.
        const softLanguage = verdict?.error === 'language' && verdict.report === false;
        if (!(softLanguage && !publicRoom && checking)) {
          return { refused: verdict?.error || 'other', by: 'gate', gate: verdict, clean };
        }
        strict = null;
        checked = clean;
      } else {
        gateVerdict = verdict;
        const masked = typeof out.masked === 'string' ? out.masked : clean;
        strict = publicRoom ? hooks.maskPublic(masked, room) : masked;
        checked = publicRoom ? strict : clean;
      }
    }
    // 9. The intercept reads the gate's clean text, before the public rooms' code masks: a correct guess typed in
    // capitals ("BANANA") is shaped like a room code and would otherwise reach it as "******". It only scores or
    // swallows a line, never delivers one, so the masks still apply to everything that is shown.
    const intercepted = hooks.intercept(msg, clean);
    if (intercepted === 'gone') return { drop: 'gone' };
    if (intercepted) return { swallowed: intercepted };
    if (!hooks.flood(msg)) return { refused: 'slow_down' };
    // 10. The AI check.
    if (checking && hasText) {
      let result;
      // The model reads the clean text too: what the room would receive, before the masks.
      try { result = await hooks.check(room, user, clean || message, { publicRoom }); } catch { result = null; }
      if (result?.givenBack) return { givenBack: result.givenBack };
      if (result?.refused) return { refused: result.refused };
      if (result?.fallback) {
        // The site moved to the strict filters before this message reserved a call: it goes out with their masks.
        if (strict === null) return { refused: 'language', by: 'gate', gate: null, clean, unchecked: result.fallback };
        return { deliver: strict, gate: gateVerdict, unchecked: result.fallback };
      }
      if (result?.verdict === 'refuse') return { refused: result.category || 'other', by: 'check', check: result, gate: gateVerdict, clean };
      if (result?.verdict === 'ok' || result?.verdict === 'report') return { deliver: checked, gate: gateVerdict, check: result };
      return { givenBack: 'unchecked' };
    }
    if (strict === null) return { refused: 'language', by: 'gate', gate: null, clean };
    return { deliver: strict, gate: gateVerdict, unchecked: hasText ? (state?.reason || 'not_configured') : null };
  }

  function countRefusal(msg, outcome) {
    if (!coolOffs) return null;
    const category = chatRefusalCategory(outcome);
    return category ? coolOffs.noteRefusal(msg.keys, category) : null;
  }

  function release(msg, outcome) {
    if (outcome.error) {
      logError(outcome.error);
      return hooks.settle(msg, 'refused', 'resting'); // never delivered without the gate
    }
    if (outcome.refused) {
      const started = countRefusal(msg, outcome);
      try { hooks.refused?.(msg, outcome); } catch (err) { logError(err); }
      if (started) {
        try { hooks.coolOffStarted?.(msg, started, outcome.refused); } catch (err) { logError(err); }
      }
      return hooks.settle(msg, 'refused', outcome.refused);
    }
    if (outcome.givenBack) return hooks.settle(msg, 'given_back', outcome.givenBack);
    if (outcome.drop) return outcome.drop === 'gone' ? undefined : hooks.settle(msg, 'refused', 'other');
    if (outcome.swallowed) return hooks.settle(msg, 'sent', null);
    const done = hooks.deliver(msg, outcome.deliver, outcome);
    if (!done?.entry) {
      // The sender left, or was muted, while the message was held: it is dropped.
      if (done?.dropped === 'muted') hooks.settle(msg, 'refused', 'muted');
      return undefined;
    }
    hooks.settle(msg, 'sent', null, done.entry.id); // the same tick as the broadcast
    try { hooks.delivered?.(msg, done.entry, outcome); } catch (err) { logError(err); }
    return undefined;
  }

  return { submit, inFlight: (user) => order.inFlight(user) };
}

// What a refusal counts toward the cool-off (D18): a gate refusal for language or contact details, or the model's
// category; null for everything else (a sender's own limits, a resting gate). A bare @word that names nobody here
// (the gate's `at` rule with nothing else contact-like in the line: `atOnly`, server/chatGateWorker.js) is still
// refused with the contact copy, but counts toward neither the cool-off nor the signals report (focus round 1, owner). Nor
// does a truly ambiguous one (`ambiguous`, server/messageGate.js contactRefusal: an address or "come" after an ellipsis or a
// round mark, "look at this... com on"): refused, never counted (focus round 11, orchestrator decision).
// Draw Phone guesses and storybook captions (server.js typedTextRefused) count the same way.
export function chatRefusalCategory(outcome) {
  if (outcome?.by === 'gate') return CHAT_GATE_REFUSALS.includes(outcome.refused) && !outcome.gate?.atOnly && !outcome.gate?.ambiguous ? outcome.refused : null;
  return outcome?.by === 'check' ? outcome.refused || null : null;
}

// The gate's self-harm alert class ("self-harm (the sender may be at risk)" in server/messageGate.js) matched this
// line: the sender alone also gets the support note, under the strict filters too (spec 2.4).
export function isSelfHarmConcern(verdict) {
  return Array.isArray(verdict?.concern) && verdict.concern.some((c) => /^self-harm\b/.test(String(c?.label || '')));
}
