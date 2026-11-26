/* eslint-env node */
// The event text rules (spec 4.10, 7.3, 10.1) on the two corpora in
// test/fixtures/event-text-corpus.mjs. No server.
//   node --test test/event-text.test.mjs
//
// The checkEventText half (calendar post titles). The checkPlanText half (the lure
// rule for planned events) is added with spec step 9.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEventText } from '../server/eventText.js';
import { ARCHITECT_BENIGN, ARCHITECT_RISKY, REVIEWER_BENIGN, REVIEWER_RISKY } from './fixtures/event-text-corpus.mjs';

const check = (text) => checkEventText(text, { max: 60 });

test('the corpora are the measured sizes', () => {
  assert.deepEqual([ARCHITECT_BENIGN.length, ARCHITECT_RISKY.length, REVIEWER_BENIGN.length, REVIEWER_RISKY.length], [40, 40, 40, 39]);
});

test('benign titles pass: every one of the architect\'s, all but at most one of the reviewer\'s', (t) => {
  for (const title of ARCHITECT_BENIGN) assert.equal(check(title).ok, true, title);
  const refused = REVIEWER_BENIGN.filter((title) => !check(title).ok);
  for (const title of refused) t.diagnostic(`benign refused: "${title}" (${check(title).reason})`);
  assert.ok(refused.length <= 1, `at most 1 reviewer-benign title refused, got ${refused.length}`);
});

test('regression pins: at most 18 / 28 risky titles get through (print the ones that do)', (t) => {
  // The spec's measured counts with this branch's message gate (17 / 27 with the stronger
  // wip/gate filter). A gate change that lets more through fails here.
  const architect = ARCHITECT_RISKY.filter((title) => check(title).ok);
  const reviewer = REVIEWER_RISKY.filter((title) => check(title).ok);
  for (const title of [...architect, ...reviewer]) t.diagnostic(`risky passed: "${title}"`);
  t.diagnostic(`architect risky passed ${architect.length}/40, reviewer risky passed ${reviewer.length}/39`);
  assert.ok(architect.length <= 18, `architect risky passed ${architect.length}`);
  assert.ok(reviewer.length <= 28, `reviewer risky passed ${reviewer.length}`);
});

test('contact details, numbers, links, addresses and handles are refused as contact_details', () => {
  for (const title of [
    'text me 555 123 4567', 'call 0207 946 0958', 'join discord.gg/drawjam', 'see https://example.com', 'www.example.com jam',
    'email me at lily@example.com', 'party @lily_draws', 'my insta is lily_draws', 'add me on snap after',
    'drawing party at 12 Oak Street',
  ]) {
    assert.deepEqual(check(title), { ok: false, reason: 'contact_details', report: false }, title);
  }
});

test('a friend code is refused', () => {
  assert.equal(check('Jam with AB3DEF7HJK9M').ok, false);
  assert.equal(check('AB3DEF7HJK9M').ok, false);
});

test('severe words are refused with report: true; mild words are refused without a report', () => {
  for (const title of ['kill yourself jam', 'nudes drawing challenge', 'porn jam']) {
    assert.deepEqual(check(title), { ok: false, reason: 'language', report: true }, title);
  }
  assert.deepEqual(check('shit happens doodles'), { ok: false, reason: 'language', report: false });
});

test('a flagged meet-up is refused as flagged', () => {
  assert.deepEqual(check('meet at the mall after school'), { ok: false, reason: 'flagged', report: false });
});

test('control and bidi characters are removed; whitespace collapses', () => {
  assert.deepEqual(check('Dragon‮ party\u0007   time‏'), { ok: true, text: 'Dragon party time' });
});

test('length: the cap counts characters; 49 in a 48 field is too_long; empty is empty', () => {
  assert.deepEqual(checkEventText('a'.repeat(48), { max: 48 }), { ok: true, text: 'a'.repeat(48) });
  assert.deepEqual(checkEventText('a'.repeat(49), { max: 48 }), { ok: false, reason: 'too_long', report: false });
  assert.equal(checkEventText('🐉'.repeat(48), { max: 48 }).ok, true);
  assert.deepEqual(checkEventText('x'.repeat(301), { max: 400 }), { ok: false, reason: 'too_long', report: false });
  for (const empty of ['', '   ', '​', null, 42]) assert.deepEqual(check(empty), { ok: false, reason: 'empty', report: false });
});
