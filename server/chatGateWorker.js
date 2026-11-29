// The room-chat gate, run off the WebSocket thread (chat spec 5.3, D8). The friend-message gate
// (server/messageGate.js) costs about half a millisecond a line on the main thread, and several on a long one,
// so server/chatGate.js runs it here, in one worker thread, and only falls back to calling gateChatLine inline
// when a worker cannot be started at all.
//
// gateChatLine is pure. It gates `forGate` (the line with the `@` dropped from every @name of someone the room
// has seen, so a mention is not read as an @handle; it defaults to the line itself) and returns both texts the
// pipeline may deliver: `masked`, with the room-chat mask on mild words, and `clean`, the line only cleaned.
// Which one goes out is the pipeline's choice, because it depends on the room and on whether the AI check runs.
// The verdict is gateMessage's, plus `atOnly: true` on a refusal that only a bare @word caused (atRuleOnly below).
// When `forGate` is not the delivered text, the delivered text is gated too, with every rule but the @handle one
// (deliveredVerdict below): the gate always judges exactly the text the other children receive (focus round 3, F2-1).
//
// `forCount` (optional) is the line without the @names of people the room has seen (chatNamesRemoved in
// server/chatPipeline.js). A contact refusal whose rest of the line, read without those names, is no contact talk is marked
// `atOnly`: a name only excuses the bare @handle rule, so the line is still refused, but a child is never paused or
// reported for mentioning a friend whose name is domain- or provider-shaped (focus round 5, orchestrator decision).
//
// As a worker (spawned by server/chatGate.js with workerData.chatGateWorker === true) it answers
//   { id, text, forGate?, forCount? }  with  { id, verdict, masked, clean }
// after first posting { ready: true }. A gate error answers verdict { ok: false, error: 'gate_failed' }.
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { foldedOf } from './lookalikes.js';
import { AT_GLUE, AT_SYMBOL, addressShapedName, cleanMessage, contactDetail, gateMessage } from './messageGate.js';
import { scan } from './moderation/textFilter.js';

// The room-chat mask: a copy of maskMessage in server.js, which a worker cannot import (test/chat-gate.test.mjs
// keeps the two the same).
export function maskMessage(message) {
  return message
    .split(/(\s+)/)
    .map((tok) => (/^\s+$/.test(tok) ? tok : scan(tok).hit ? '*'.repeat(Math.max(3, tok.length)) : tok))
    .join('');
}
const GATE_FAILED = Object.freeze({ ok: false, error: 'gate_failed' });

// An @ that starts a word ("@pip", "hi @pip!", "@^pip"), never the @ inside an email ("bob@gmail", "bob\u0301@gmail",
// "lily~@mac"), and the word it starts. What glues an @ to its left is the gate's AT_GLUE, as in chatGateInput
// (server/chatPipeline.js), and up to two symbols may follow the @, as in the gate's `at` rule.
const AT_WORD = new RegExp(`(?<!${AT_GLUE})@(?=${AT_SYMBOL}{0,2}[\\p{L}\\p{N}_])`, 'gu');
const AT_NAME = new RegExp(`(?<!${AT_GLUE})@${AT_SYMBOL}{0,2}([\\p{L}\\p{N}_.-]+)`, 'gu');
const AT_LEFT = new RegExp(`@(?=${AT_SYMBOL}{0,2}[\\p{L}\\p{N}_])`, 'u');
// An @word shaped like an account name: a digit, an underscore, or an inner dot or hyphen ("@lily_draws22",
// "@bob.art", "@lily-draws").
const HANDLE_SHAPED = /[\p{N}_]|[\p{L}\p{N}][.-][\p{L}\p{N}]/u;
// Asking to be added, followed or messaged, or naming an app, a game account or an address book word: with any of
// these in the line, its @word is read as a handle.
// Handle talk without those (focus round 2, N2), counted only in a contact sense (focus round 3, F2-3): follow, ping,
// dm, tag and chat followed by me, us or my ("@x follow me", "@x tag me", "@x chat with me"); follow, ping or dm ending
// the line, also with only pls, plz, please, ok, okay or 4 after it ("@x follow", "@x dm", "@x follow pls", "@x follow
// ok?"), or with "4" and a word ("@x dm 4 collab": focus round 4, R3-6); "dms" and "dm open" ("@x dms open"); "on the
// gram", or "the gram" ending the line; "look it up" or "is me" ending the line ("@x look it up", "@x is me", "@x that's
// me"); and "my at" / "my @". Not "@x follow the arrow", "@x ping pong", "@x look it up in the book", "@x thats me in the
// corner", "@x whos following", "@x my tag is purple" or "@x the gram cracker".
const FIND_ME_WORDS = /\b(?:add|follow|dm|pm|msg|message|text|call|find|friend|sub|subscribe|hit|look|search)\s+(?:me|my|u|you|up|back|for|to)\b|\b(?:follow(?:s|ing|ed)?|ping|dm|tag|chat(?:\s+w(?:ith)?)?)\s+(?:me|us|my)\b|\b(?:follow|ping|dm)(?:[^\p{L}\p{N}]*\b(?:pls|plz|please|ok|okay|4))*(?=[^\p{L}\p{N}]*$)|\b(?:follow|ping|dm)\s+4\s+\p{L}|\bdms\b|\bdm\s+(?:(?:is|r|are)\s+)?open\b|\bon\s+(?:(?:the|my|ur|your)\s+)?gram\b|\b(?:the|my|ur|your)\s+gram(?=[^\p{L}\p{N}]*$)|\blook\s+(?:it|that|this|them)\s+up(?=[^\p{L}\p{N}]*$)|\b(?:is|its|it['’]s|thats|that['’]s)\s+me(?=[^\p{L}\p{N}]*$)|\bmy\s+(?:at\b|@(?![\p{L}\p{N}_]))|\b(?:hmu|f4f|l4l|sub4sub|followback|follow4follow)\b|\b(?:discord|disc|dc|snap\s?chat|snap|sc|kik|insta(?:gram)?|ig|tik\s?tok|tt|whats\s?app|telegram|messenger|face\s?time|skype|twitter|twitch|facebook|fb|youtube|yt|wechat|viber|bereal|threads|reddit|roblox|fortnite|minecraft|xbox|psn|playstation|steam|epic|gmail|e-?mail|mail|number|phone|account|acc|channel|profile|handle|user\s?name|username|ign|gamer\s?tag|gt)\b/iu;
// Read on the line with its @ signs: a tag that names the @word ("my tag is @lilyxdraws", "your tag: @x").
const TAG_IS_AT = /\b(?:my|ur|your)\s+tag\s*(?:(?:is|=|:)\s*)?@/iu;
// A refusal by the gate's `at` rule alone (focus round 1, owner): an @word that names nobody the room knows, with
// nothing else contact-like in the line. Every @ before a word starts that word, no @word is shaped like an account
// name, the line asks nobody to add, follow or message anyone and names no app, and the line read without those @
// signs is no contact detail and raises no alert and no flag (neither contact nor concern: "how old are you" stays a
// signal). Such a line is still refused (the room does not know the name); the pipeline counts it toward neither the
// cool-off nor the signals report. Anything else stays counted, as before. Nor is it a bare @word when the line with its
// @ signs, read by every rule but the bare @handle one, is a contact detail: an email provider after the @ ("write to sam
// @hotmail", "sam @aoI com", as "@gmail" always counted) or an address spelled with the @ ("lily @samdraws dot club":
// focus round 7, FV6-2 and FV6-6).
function atRuleOnly(gated, verdict) {
  if (verdict.ok || verdict.error !== 'contact_details' || verdict.rule !== 'at' || verdict.alert) return false;
  const line = cleanMessage(gated);
  const names = [...line.matchAll(AT_NAME)].map((m) => m[1]);
  if (!names.length || names.some((name) => HANDLE_SHAPED.test(name))) return false;
  if (contactDetail(line, undefined, { atHandles: false })) return false;
  return quietWithoutAts(line.replace(AT_WORD, ''), line);
}
// The rest of a line, its @ signs before words dropped, is no contact talk: no glued @ left (an email shape), none of the
// handle-talk words (also in the folded reading: "gma\u0456l" is "gmail"), no tag that names an @word in `line`, and the
// gate delivers it with no alert and no flag.
function quietWithoutAts(words, line) {
  if (AT_LEFT.test(words) || FIND_ME_WORDS.test(words) || FIND_ME_WORDS.test(foldedOf(words)) || TAG_IS_AT.test(line)) return false;
  if (!words.trim()) return true;
  let again;
  try { again = gateMessage(words, { maskMessage }); } catch { return false; }
  return again.ok === true && !again.alert && !(Array.isArray(again.flags) && again.flags.length);
}

// Where the mention reading dropped an @: `gated` is `clean` with the @ of each mention taken out (chatGateInput). The
// indexes in `clean` of those @ signs, or null when `gated` is not `clean` with only @ signs taken out.
function droppedAts(clean, gated) {
  const at = [];
  let j = 0;
  for (let i = 0; i < clean.length; i += 1) {
    if (j < gated.length && clean[i] === gated[j]) j += 1;
    else if (clean[i] === '@') at.push(i);
    else return null;
  }
  return j === gated.length ? at : null;
}
// The delivered text without its mentions: each @ the mention reading dropped, with the name word after it. null when a
// dropped @ stands before a word an @ turns into an address ("@proton.me"), which chatGateInput never reads as a mention.
const NAME_WORD = /^[\p{L}\p{N}\p{M}_.'’-]*/u;
function withoutMentions(clean, ats) {
  let out = clean;
  for (const index of [...ats].reverse()) {
    const word = NAME_WORD.exec(out.slice(index + 1))[0];
    if (addressShapedName(word.replace(/['’]+$/u, ''))) return null;
    out = `${out.slice(0, index)} ${out.slice(index + 1 + word.length)}`;
  }
  return out;
}

// The verdict for a line with @mentions, from its two readings: `named`, gateMessage's answer for the line with the @ of
// each mention dropped (only the @handle rule needs that copy), and `seen`, its answer for the delivered text itself
// with every rule but the @handle one (`atHandles: false`: an @ glued to its left, an email, a link, a phone number, a
// provider after an @, contact words, severe and mild words). A refusal of the delivered text wins over a delivery and
// over a bare @word refusal. A contact refusal that only the delivered text's @ signs cause is still refused, but it is
// marked `atOnly`, so it counts toward neither the cool-off nor the signals report, when the rest of the line is no
// contact talk: `rest` (the line without the @names of people here, from the pipeline's forCount) when the pipeline sent
// it, else the line without the mentions this reading dropped (focus round 4, R3-1; focus round 5). "@Gmail Pal email me"
// still counts. A truly ambiguous refusal of `named` (gateMessage's `ambiguous`: counted by nobody, focus round 11) gives way
// to a refusal of the delivered text, as a bare @word refusal does. Delivered: the delivered text masked, with the signals
// of both readings.
function deliveredVerdict(named, seen, clean, gated, rest) {
  if (!seen.ok && (named.ok || named.atOnly || named.ambiguous)) {
    if (seen.error !== 'contact_details' || seen.alert) return seen;
    let quiet;
    if (rest !== null) quiet = quietWithoutAts(rest.replace(AT_WORD, ''), clean);
    else {
      const ats = droppedAts(clean, gated);
      const without = ats ? withoutMentions(clean, ats) : null;
      quiet = without !== null ? quietWithoutAts(without.replace(AT_WORD, ''), clean) : atRuleOnly(clean, { ...seen, rule: 'at' });
    }
    return quiet ? { ...seen, atOnly: true } : seen;
  }
  if (!named.ok) return excused(named, clean, rest);
  const concern = [...named.concern];
  for (const item of seen.concern) if (!concern.some((c) => c.label === item.label && c.text === item.text)) concern.push(item);
  return { ...seen, flags: [...new Set([...named.flags, ...seen.flags])], alert: named.alert || seen.alert, strong: named.strong || seen.strong, concern };
}
// A contact refusal (no alert) of a line that names someone here with an @ is `atOnly` when the rest of the line without
// those names is no contact talk: "write to sam @lily.art" with a "lily.art" here, "lily @gmail" with a "gmail" here.
function excused(verdict, clean, rest) {
  if (verdict.ok || verdict.error !== 'contact_details' || verdict.alert || verdict.atOnly) return verdict;
  if (rest === null || rest === clean) return verdict;
  return quietWithoutAts(rest.replace(AT_WORD, ''), clean) ? { ...verdict, atOnly: true } : verdict;
}

// One chat line through the gate. `verdict` is gateMessage's answer for `forGate` and, when that is not the delivered
// text, for the delivered text too (deliveredVerdict). `masked` is the text to deliver with mild words masked (null when
// the gate refused the line); `clean` is cleanMessage(text), which the pipeline delivers instead in a private room while
// the AI check runs. `forCount` only decides whether a contact refusal counts (excused above).
export function gateChatLine({ text, forGate, forCount } = {}) {
  const line = typeof text === 'string' ? text : '';
  const gated = typeof forGate === 'string' ? forGate : line;
  let verdict;
  try { verdict = gateMessage(gated, { maskMessage }); } catch { return { verdict: GATE_FAILED, masked: null, clean: '' }; }
  if (atRuleOnly(gated, verdict)) verdict = { ...verdict, atOnly: true };
  const clean = cleanMessage(line);
  let rest = null;
  try { rest = typeof forCount === 'string' ? cleanMessage(forCount) : null; } catch { rest = null; }
  if (gated !== line && cleanMessage(gated) !== clean) {
    let seen;
    try { seen = gateMessage(clean, { maskMessage, atHandles: false }); } catch { return { verdict: GATE_FAILED, masked: null, clean: '' }; }
    try { verdict = deliveredVerdict(verdict, seen, clean, cleanMessage(gated), rest); } catch { return { verdict: GATE_FAILED, masked: null, clean: '' }; }
  } else {
    try { verdict = excused(verdict, clean, rest); } catch { return { verdict: GATE_FAILED, masked: null, clean: '' }; }
  }
  return { verdict, masked: verdict.ok ? verdict.text : null, clean };
}

// A fresh gate spends about 0.4 s on its first line and 0.08 s on its second (the pattern engine compiles its
// paths lazily), which the pool's per-line timeout would blame on whoever chatted first after a restart. These
// lines take that cost (about 0.5 s) before the worker says it is ready: afterwards no corpus line took more than
// ~70 ms on its first pass.
const WARM_UP = [
  'hello! look at my dragon, do u like it?? 😀',
  'add me on snap bob22 or 555 123 4567',
  'w h e r e d o u l i v e',
];

// Answers gate requests on `port` with `handle` (gateChatLine; tests wrap it), after warming the gate up and
// posting { ready: true }.
export function serve(port, handle = gateChatLine) {
  for (const text of WARM_UP) gateChatLine({ text });
  port.on('message', (msg) => {
    if (!msg || !Number.isSafeInteger(msg.id)) return;
    let out;
    try {
      out = handle({
        text: typeof msg.text === 'string' ? msg.text : '',
        forGate: typeof msg.forGate === 'string' ? msg.forGate : undefined,
        forCount: typeof msg.forCount === 'string' ? msg.forCount : undefined,
      });
    } catch {
      out = { verdict: GATE_FAILED, masked: null, clean: '' };
    }
    port.postMessage({ id: msg.id, verdict: out.verdict, masked: out.masked, clean: out.clean });
  });
  port.postMessage({ ready: true });
}

if (!isMainThread && parentPort && workerData?.chatGateWorker === true) serve(parentPort);
