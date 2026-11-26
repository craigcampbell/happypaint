// Room chat checks (the gate in every room, and the AI check when the server has its dedicated key): the
// constants and the copy shared by the server and the studio. Browser-safe and pure: no Node globals, no I/O.
//
// Rooms only ever say "chat". The words "chat checks", "AI check" and "strict filters" belong to the admin card
// and the docs; no string a child reads names a model or a vendor, says "safe" as a promise, or says "monitored".

// The one line at the top of every open chat panel while the gate or the AI check runs (the server sends
// `connected.chatNotice === 'checked'`). It is true in both states: the AI check and the strict filters are both
// checks, and the Safety page explains them. The whole line links to CHAT_NOTICE_HREF.
export const CHAT_NOTICE = 'Chat is checked to keep it kind and safe.';
export const CHAT_NOTICE_HREF = '/safety#chat';
export const CHAT_NOTICE_ON = 'checked'; // the only non-null value of connected.chatNotice

// New bundles say so in their auth frame (`caps: [CHAT_CAPS]`). A socket without it is an old cached bundle, which
// gets personal system lines instead of the strip and the notes.
export const CHAT_CAPS = 'chat2';
// A client's id for one message, generated per message by new clients and echoed in chat_settled.
export const CHAT_CLIENT_ID = /^[0-9a-f]{16,32}$/;
export const isChatClientId = (value) => typeof value === 'string' && CHAT_CLIENT_ID.test(value);

// The longest chat message the server keeps (it slices to this before anything else).
export const CHAT_MAX = 300;
// Messages one sender may have waiting for a check at once (4 during a live Draw & Guess round). One more is
// handed back as `busy`.
export const CHAT_IN_FLIGHT = 3;
export const CHAT_IN_FLIGHT_ROUND = 4;
// How long a refused or handed-back note stays in the sender's chat panel.
export const CHAT_NOTE_MS = 30_000;
// After a reconnect, placeholders left from the previous socket turn into "Couldn't check" notes after this
// grace: the server may still deliver them under the new socket of the same account.
export const CHAT_PENDING_GRACE_MS = 5_000;

// The model's answer. The categories are the response schema's enum, in its order (spec 4.6).
export const CHAT_CHECK_VERDICTS = Object.freeze(['ok', 'report', 'refuse']);
export const CHAT_CHECK_CATEGORIES = Object.freeze([
  'none', 'personal_info', 'contact_request', 'sexual', 'grooming', 'bullying', 'threat', 'hate', 'self_harm', 'other',
]);

// chat_settled { clientId, outcome, reason?, msgId? }
export const CHAT_OUTCOMES = Object.freeze(['sent', 'refused', 'given_back']);

const BE_KIND = 'Not sent: please be kind.';
const NOT_OK = "Not sent: that isn't OK here.";
const OTHER = "Not sent: that message can't be shared here.";
const RESTING = 'Chat is taking a short break. Try again in a moment.';

// What the sender reads when a message is not sent (outcome 'refused'), by chat_settled.reason. A refusal by the
// model carries its category; a refusal by the gate carries `contact_details` or `language`; the rest are the
// sender's own pauses and limits, and the gate worker restarting (`resting`).
export const CHAT_REFUSED_COPY = Object.freeze({
  personal_info: 'Not sent: it looked like personal information (a name, school, place, number or account). Keep those private!',
  contact_request: "Not sent: please don't ask people for their contact details or where they are.",
  contact_details: 'Not sent: that looked like contact details. Keep them private!',
  sexual: NOT_OK,
  grooming: "Not sent: that isn't OK here. A moderator may look at this chat.",
  bullying: BE_KIND,
  threat: BE_KIND,
  hate: BE_KIND,
  // The rules ask for a report, never a refusal, when the writer may hurt themselves; a model that refuses anyway
  // gets the general line (the support note goes with it, CHAT_SUPPORT_NOTE).
  self_harm: OTHER,
  language: "Not sent: that has words that aren't OK here.",
  other: OTHER,
  none: OTHER,
  cooling_off: 'Chat is paused for you for a few minutes.',
  // The limits reset at 00:00 UTC, which is the same afternoon in the Americas, so neither says "tomorrow".
  daily_limit: "That's a lot of messages today! Chat comes back later. You can keep drawing.",
  network_limit: 'Lots of chat from your network today! Chat comes back later. You can keep drawing.',
  slow_down: 'Whoa, slow down a little, try again in a moment! 🐢',
  resting: RESTING,
  muted: "You're muted by a host right now.",
  doodle: "That doodle couldn't be sent, try drawing it again!",
});

// What the sender reads when a message could not be checked and is handed back (outcome 'given_back'). The text
// stays in (or goes back to) their input box.
export const CHAT_GIVEN_BACK_COPY = Object.freeze({
  unchecked: "Couldn't check that message. Tap send to try again.",
  unclear: "Couldn't check that one. Try saying it another way.",
  busy: 'Lots of messages are being checked right now. Tap send to try again.',
  resting: RESTING,
});

// The copy for one chat_settled frame, or null for a sent message. An unknown reason gets the general line of its
// outcome, so a newer server never leaves an older page without words.
export function chatSettledCopy(outcome, reason) {
  if (outcome === 'refused') return Object.hasOwn(CHAT_REFUSED_COPY, reason) ? CHAT_REFUSED_COPY[reason] : CHAT_REFUSED_COPY.other;
  if (outcome === 'given_back') return Object.hasOwn(CHAT_GIVEN_BACK_COPY, reason) ? CHAT_GIVEN_BACK_COPY[reason] : CHAT_GIVEN_BACK_COPY.unchecked;
  return null;
}

// The personal limits: a refusal with one of these reasons is a pause for one person (or one network's guests),
// never a room-wide change, and an old bundle gets it as a personal system line.
export const CHAT_PERSONAL_LIMITS = Object.freeze(['daily_limit', 'network_limit', 'cooling_off']);
// The chat_blocked reasons the server may send an old bundle (one that sent no clientId), besides today's
// `slow_down`, `doodle` and `book_page`.
export const CHAT_BLOCKED_REASONS = Object.freeze(['contact_details', 'resting', 'daily_limit', 'network_limit', 'cooling_off']);

// Personal system lines for old cached bundles (no caps in their auth frame), sent to that socket only and never
// buffered: the notice on joining, and a handed-back message.
export const CHAT_OLD_BUNDLE_JOIN_LINE = CHAT_NOTICE;
export const CHAT_OLD_BUNDLE_GIVEN_BACK_LINE = "Your last message couldn't be checked. Please send it again.";

// Sent to the writer alone, as a system-styled note, when the model reports self_harm or the gate's self-harm alert
// class matches (so it works under the strict filters too).
export const CHAT_SUPPORT_NOTE = "If you're feeling unsafe or very sad, please tell a grown-up you trust right now.";
export const CHAT_SUPPORT_LINK = Object.freeze({ label: 'Get help', href: '/safety#help' });

// Hosts and co-hosts of a private room can be children, so their alerts never carry the text or words like
// "grooming": only one of these child-safe labels.
export const CHAT_HOST_LABELS = Object.freeze({
  personal_info: 'personal information',
  contact_request: 'personal information',
  contact_details: 'contact details',
  bullying: 'unkind',
  threat: 'unkind',
  hate: 'unkind',
  sexual: 'not OK here',
  grooming: 'not OK here',
  self_harm: 'not OK here',
  language: 'not OK here',
  other: 'not OK here',
  none: 'not OK here',
});
export const chatHostLabel = (reason) => (Object.hasOwn(CHAT_HOST_LABELS, reason) ? CHAT_HOST_LABELS[reason] : CHAT_HOST_LABELS.other);
// The host alert when a sender's chat is paused (mod_alert { kind: 'chat', level: 'warn', source: 'auto' }).
export const chatPausedReason = (name, reason) => `Chat paused for ${name} for a while (${chatHostLabel(reason)})`;
// New clients toast this for mod_alert { kind: 'chat' }; old clients keep today's drawing wording.
export const CHAT_MOD_ALERT_TOAST = '🛡️ A chat message was stopped';

// The site's chat-check state (admin card and server log only; rooms are never told). `legacy` is today's word
// filter (the gate off and no key), `filters` the strict filters (with a reason), `checked` the AI check.
export const CHAT_CHECK_MODES = Object.freeze(['checked', 'filters', 'legacy']);
export const CHAT_FILTER_REASONS = Object.freeze([
  'not_configured', 'switched_off', 'ledger', 'cost_guard', 'provider', 'key_limit', 'bad_key', 'budget', 'day_share',
]);
// The strict-filter reasons that raise the fallback alert after 10 minutes (budget has its own 100% alert,
// day_share is planned pacing and switched_off is the operator's own act).
export const CHAT_FALLBACK_ALERT_REASONS = Object.freeze(['provider', 'key_limit', 'bad_key', 'cost_guard', 'ledger', 'not_configured']);

const formatUsd = (usd) => `$${Number(usd || 0).toFixed(Number.isInteger(Number(usd)) ? 0 : 2)}`;
// The admin card's text for a state (spec 5.4). `budget` names the cap and the day checks come back ("December 1"
// or whatever the caller passes as `resumesOn`).
export function chatStateText(mode, reason, { capUsd = 20, resumesOn = 'the 1st' } = {}) {
  if (mode === 'checked') return 'Checking every message';
  if (mode === 'legacy') return 'Old word filter (gate off)';
  switch (reason) {
    case 'not_configured': return 'no dedicated OpenRouter key';
    case 'switched_off': return 'switched off in the server settings';
    case 'ledger': return "the spend ledger can't be written";
    case 'cost_guard': return 'a check cost more than expected; restart after checking the model price';
    case 'provider': return "the checking service isn't answering";
    case 'key_limit': return "the OpenRouter key's limit was reached";
    case 'bad_key': return 'the OpenRouter key was refused';
    case 'budget': return `this month's ${formatUsd(capUsd)} is used up; back on ${resumesOn}`;
    case 'day_share': return "today's share is used up; back at 00:00 UTC";
    default: return 'the strict filters are running';
  }
}
