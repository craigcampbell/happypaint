// The shared chat-check constants and copy (src/data/chatCheck.js): every chat_settled reason has words, the
// categories are the model schema's enum, and the room copy is exactly the spec's (chat spec 2.4 and 4.6).
//   node --test test/chat-check-data.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  CHAT_BLOCKED_REASONS, CHAT_CAPS, CHAT_CHECK_CATEGORIES, CHAT_CHECK_MODES, CHAT_CHECK_VERDICTS,
  CHAT_FALLBACK_ALERT_REASONS, CHAT_FILTER_REASONS, CHAT_GIVEN_BACK_COPY, CHAT_HOST_LABELS, CHAT_IN_FLIGHT,
  CHAT_IN_FLIGHT_ROUND, CHAT_MAX, CHAT_MOD_ALERT_TOAST, CHAT_NOTICE, CHAT_NOTICE_HREF, CHAT_NOTICE_ON,
  CHAT_OLD_BUNDLE_GIVEN_BACK_LINE, CHAT_OLD_BUNDLE_JOIN_LINE, CHAT_OUTCOMES, CHAT_PERSONAL_LIMITS, CHAT_REFUSED_COPY,
  CHAT_SUPPORT_LINK, CHAT_SUPPORT_NOTE, chatHostLabel, chatPausedReason, chatSettledCopy, chatStateText,
  isChatClientId,
} from '../src/data/chatCheck.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

// The response schema's category enum, exactly as spec 4.6 writes it.
const SCHEMA_CATEGORIES = ['none', 'personal_info', 'contact_request', 'sexual', 'grooming', 'bullying', 'threat', 'hate', 'self_harm', 'other'];

// Spec 2.4, the "Not sent" table, row by row (bullying, threat and hate share one row).
const REFUSED = {
  personal_info: 'Not sent: it looked like personal information (a name, school, place, number or account). Keep those private!',
  contact_request: "Not sent: please don't ask people for their contact details or where they are.",
  contact_details: 'Not sent: that looked like contact details. Keep them private!',
  sexual: "Not sent: that isn't OK here.",
  grooming: "Not sent: that isn't OK here. A moderator may look at this chat.",
  bullying: 'Not sent: please be kind.',
  threat: 'Not sent: please be kind.',
  hate: 'Not sent: please be kind.',
  language: "Not sent: that has words that aren't OK here.",
  other: "Not sent: that message can't be shared here.",
  cooling_off: 'Chat is paused for you for a few minutes.',
  daily_limit: "That's a lot of messages today! Chat comes back later. You can keep drawing.",
  network_limit: 'Lots of chat from your network today! Chat comes back later. You can keep drawing.',
  slow_down: 'Whoa, slow down a little, try again in a moment! 🐢',
  resting: 'Chat is taking a short break. Try again in a moment.',
};
// Spec 2.4, the "Couldn't check" table, and 4.2's fourth given-back reason (the gate worker restarting).
const GIVEN_BACK = {
  unchecked: "Couldn't check that message. Tap send to try again.",
  unclear: "Couldn't check that one. Try saying it another way.",
  busy: 'Lots of messages are being checked right now. Tap send to try again.',
  resting: 'Chat is taking a short break. Try again in a moment.',
};

test('the notice is the spec 2.4 line and links to the Safety page chat section', () => {
  assert.equal(CHAT_NOTICE, 'Chat is checked to keep it kind and safe.');
  assert.equal(CHAT_NOTICE_HREF, '/safety#chat');
  assert.equal(CHAT_NOTICE_ON, 'checked');
  assert.equal(CHAT_OLD_BUNDLE_JOIN_LINE, CHAT_NOTICE);
  assert.equal(CHAT_OLD_BUNDLE_GIVEN_BACK_LINE, "Your last message couldn't be checked. Please send it again.");
  assert.equal(CHAT_CAPS, 'chat2');
});

test('the categories are the schema enum, and the verdicts and outcomes are the wire values', () => {
  assert.deepEqual([...CHAT_CHECK_CATEGORIES], SCHEMA_CATEGORIES);
  assert.deepEqual([...CHAT_CHECK_VERDICTS], ['ok', 'report', 'refuse']);
  assert.deepEqual([...CHAT_OUTCOMES], ['sent', 'refused', 'given_back']);
  assert.ok(Object.isFrozen(CHAT_CHECK_CATEGORIES) && Object.isFrozen(CHAT_REFUSED_COPY) && Object.isFrozen(CHAT_GIVEN_BACK_COPY));
});

test('every refused reason has the exact spec copy', () => {
  for (const [reason, copy] of Object.entries(REFUSED)) {
    assert.equal(CHAT_REFUSED_COPY[reason], copy, reason);
    assert.equal(chatSettledCopy('refused', reason), copy, reason);
  }
});

test('every given-back reason has the exact spec copy', () => {
  assert.deepEqual({ ...CHAT_GIVEN_BACK_COPY }, GIVEN_BACK);
  for (const [reason, copy] of Object.entries(GIVEN_BACK)) assert.equal(chatSettledCopy('given_back', reason), copy, reason);
});

test('every model category, every personal limit and every old-bundle reason has refused copy', () => {
  for (const category of SCHEMA_CATEGORIES) assert.equal(typeof CHAT_REFUSED_COPY[category], 'string', category);
  for (const reason of [...CHAT_PERSONAL_LIMITS, ...CHAT_BLOCKED_REASONS, 'muted', 'doodle']) {
    assert.equal(typeof CHAT_REFUSED_COPY[reason], 'string', reason);
  }
  for (const copy of [...Object.values(CHAT_REFUSED_COPY), ...Object.values(CHAT_GIVEN_BACK_COPY)]) {
    assert.ok(copy.length > 10 && copy.length <= 120, copy);
  }
});

test('an unknown reason falls back to the general line of its outcome; sent has no note', () => {
  assert.equal(chatSettledCopy('refused', 'something_new'), REFUSED.other);
  assert.equal(chatSettledCopy('refused', '__proto__'), REFUSED.other);
  assert.equal(chatSettledCopy('refused', 'toString'), REFUSED.other);
  assert.equal(chatSettledCopy('given_back', 'something_new'), GIVEN_BACK.unchecked);
  assert.equal(chatSettledCopy('given_back'), GIVEN_BACK.unchecked);
  assert.equal(chatSettledCopy('sent'), null);
  assert.equal(chatSettledCopy('sent', 'ok'), null);
});

test("the copy the studio already shows today is reused word for word", () => {
  const app = read('src/App.jsx');
  for (const reason of ['slow_down', 'muted', 'doodle']) assert.ok(app.includes(CHAT_REFUSED_COPY[reason]), reason);
});

test('copy a child reads never names a model or vendor, promises safety or says monitored', () => {
  const childFacing = [CHAT_NOTICE, CHAT_OLD_BUNDLE_GIVEN_BACK_LINE, CHAT_SUPPORT_NOTE, CHAT_MOD_ALERT_TOAST,
    ...Object.values(CHAT_REFUSED_COPY), ...Object.values(CHAT_GIVEN_BACK_COPY), ...Object.values(CHAT_HOST_LABELS)];
  for (const line of childFacing) {
    assert.doesNotMatch(line, /\b(?:ai|openrouter|haiku|claude|gpt|gemini|model|monitor(?:ed|ing)?|24\/7|strict filters?|chat checks?)\b/i, line);
  }
  // "safe" only as the purpose in the notice ("to keep it kind and safe"), never as a promise.
  for (const line of childFacing.filter((l) => l !== CHAT_NOTICE)) assert.doesNotMatch(line, /\bsafe\b/i, line);
});

test('the self-harm support note and its link', () => {
  assert.equal(CHAT_SUPPORT_NOTE, "If you're feeling unsafe or very sad, please tell a grown-up you trust right now.");
  assert.deepEqual({ ...CHAT_SUPPORT_LINK }, { label: 'Get help', href: '/safety#help' });
});

test('host labels are child-safe and never the model category', () => {
  const allowed = new Set(['personal information', 'contact details', 'unkind', 'not OK here']);
  for (const reason of [...SCHEMA_CATEGORIES, 'contact_details', 'language']) {
    assert.ok(allowed.has(chatHostLabel(reason)), reason);
    assert.doesNotMatch(chatHostLabel(reason), /grooming|sexual|self.harm|hate/i);
  }
  assert.equal(chatHostLabel('hate'), 'unkind');
  assert.equal(chatHostLabel('personal_info'), 'personal information');
  assert.equal(chatHostLabel('contact_details'), 'contact details');
  assert.equal(chatHostLabel('grooming'), 'not OK here');
  assert.equal(chatHostLabel('nonsense'), 'not OK here');
  assert.equal(chatPausedReason('Sam', 'hate'), 'Chat paused for Sam for a while (unkind)');
  assert.equal(CHAT_MOD_ALERT_TOAST, '🛡️ A chat message was stopped');
});

test('limits and the client id shape', () => {
  assert.equal(CHAT_MAX, 300);
  assert.equal(CHAT_IN_FLIGHT, 3);
  assert.equal(CHAT_IN_FLIGHT_ROUND, 4);
  assert.ok(isChatClientId('0123456789abcdef'));
  assert.ok(isChatClientId('0123456789abcdef0123456789abcdef'));
  for (const bad of ['0123456789abcde', '0123456789abcdef0123456789abcdef0', '0123456789ABCDEF', 'g123456789abcdef', 1234, null, undefined]) {
    assert.equal(isChatClientId(bad), false, String(bad));
  }
  assert.deepEqual([...CHAT_BLOCKED_REASONS], ['contact_details', 'resting', 'daily_limit', 'network_limit', 'cooling_off']);
  assert.deepEqual([...CHAT_PERSONAL_LIMITS], ['daily_limit', 'network_limit', 'cooling_off']);
});

test('state texts follow the spec 5.4 table', () => {
  assert.deepEqual([...CHAT_CHECK_MODES], ['checked', 'filters', 'legacy']);
  assert.equal(chatStateText('checked'), 'Checking every message');
  assert.equal(chatStateText('legacy'), 'Old word filter (gate off)');
  const expected = {
    not_configured: 'no dedicated OpenRouter key',
    switched_off: 'switched off in the server settings',
    ledger: "the spend ledger can't be written",
    cost_guard: 'a check cost more than expected; restart after checking the model price',
    provider: "the checking service isn't answering",
    key_limit: "the OpenRouter key's limit was reached",
    bad_key: 'the OpenRouter key was refused',
    budget: "this month's $20 is used up; back on December 1",
    day_share: "today's share is used up; back at 00:00 UTC",
  };
  assert.deepEqual([...CHAT_FILTER_REASONS].sort(), Object.keys(expected).sort());
  for (const [reason, text] of Object.entries(expected)) {
    assert.equal(chatStateText('filters', reason, { capUsd: 20, resumesOn: 'December 1' }), text, reason);
  }
  assert.equal(chatStateText('filters', 'budget', { capUsd: 12.5, resumesOn: 'the 1st' }), "this month's $12.50 is used up; back on the 1st");
  assert.deepEqual([...CHAT_FALLBACK_ALERT_REASONS].sort(), ['bad_key', 'cost_guard', 'key_limit', 'ledger', 'not_configured', 'provider']);
});

test('the module is pure: no Node or browser globals, no imports', () => {
  const source = read('src/data/chatCheck.js');
  assert.doesNotMatch(source, /^\s*import\s/m);
  assert.doesNotMatch(source, /\b(?:process|require|Buffer|window|document|localStorage|sessionStorage|fetch)\b/);
});
