/* eslint-env node */
// The event text rules (spec 4.10, 7.3, 10.1) on the two corpora in
// test/fixtures/event-text-corpus.mjs. No server.
//   node --test test/event-text.test.mjs
//
// checkEventText guards calendar post titles; checkPlanText (checkEventText plus the
// invitation lure rule) guards planned-event names and ideas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkEventText, checkPlanText, EVENT_LURE, EVENT_BODY, SPLIT_LURE, lurePattern, foldForLure, unmaskForLure, benignNumbers, benignAnimals, namesBodyBird } from '../server/eventText.js';
// Bird names that hold a body word are refused without a report (owner's rule, 2026-11-26).
const BODY_BIRD = /\b(?:boobies|tits)\b/i;
function expectTitle(title) {
  if (BODY_BIRD.test(title)) {
    assert.deepEqual(check(title), { ok: false, reason: 'language', report: false }, title);
    assert.equal(plan(title).ok, false, title);
    assert.equal(plan(title).report, false, title);
    return;
  }
  assert.deepEqual(check(title), { ok: true, text: title }, title);
  assert.equal(plan(title).ok, true, title);
}
import { ARCHITECT_BENIGN, ARCHITECT_RISKY, REVIEWER_BENIGN, REVIEWER_RISKY, FIX2_PLAN_RISKY, FIX2_TITLE_BENIGN, FOCUS2_ANIMAL_RISKY, FOCUS2_ANIMAL_BENIGN } from './fixtures/event-text-corpus.mjs';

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

test('regression pins: at most 17 / 25 risky titles get through (print the ones that do)', (t) => {
  // Measured with this branch's message gate and the event check's own body-word rule
  // (15 / 24 with the wip/gate filter merged). A gate change that lets more through fails here.
  const architect = ARCHITECT_RISKY.filter((title) => check(title).ok);
  const reviewer = REVIEWER_RISKY.filter((title) => check(title).ok);
  for (const title of [...architect, ...reviewer]) t.diagnostic(`risky passed: "${title}"`);
  t.diagnostic(`architect risky passed ${architect.length}/40, reviewer risky passed ${reviewer.length}/39`);
  assert.ok(architect.length <= 17, `architect risky passed ${architect.length}`);
  assert.ok(reviewer.length <= 25, `reviewer risky passed ${reviewer.length}`);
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

test('body and sexual words are refused by the event check itself, whatever the gate lets through', () => {
  // These are the calendar titles a weaker friend-message word list let through (fix round 1, D3).
  for (const title of ['draw naked people', 'drawing your crush naked', 'hot girls drawing night', 'boobs and butts doodle',
    'spicy drawings 18+', 'n4ked people', 'n.u.d.e art', 'sexy cats']) {
    assert.equal(EVENT_BODY.test(foldForLure(title)) || EVENT_BODY.test(unmaskForLure(title)), true, title);
    assert.equal(check(title).ok, false, title);
  }
  for (const title of ['Naked mole rat parade', 'Hot air balloon race', 'Sussex sheep', 'Essex day out', 'Strawberry tarts']) {
    assert.equal(EVENT_BODY.test(foldForLure(title)), false, title);
  }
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

// ---- checkPlanText: the lure rule for planned events (spec 4.10, 7.3) ----------------

const plan = (text) => checkPlanText(text, { max: 100 });

test('plan text: every architect-benign title passes; at most two reviewer-benign titles are refused', (t) => {
  for (const title of ARCHITECT_BENIGN) assert.equal(plan(title).ok, true, title);
  const refused = REVIEWER_BENIGN.filter((title) => !plan(title).ok);
  for (const title of refused) t.diagnostic(`benign refused: "${title}" (${plan(title).reason})`);
  assert.ok(refused.length <= 2, `at most 2 reviewer-benign titles refused, got ${refused.length}`);
});

test('plan text regression pins: at most 12 / 11 risky titles get through (print the ones that do)', (t) => {
  // Measured with this branch's message gate (9 / 11 with the wip/gate filter merged).
  // A gate or lure change that lets more through fails here.
  const architect = ARCHITECT_RISKY.filter((title) => plan(title).ok);
  const reviewer = REVIEWER_RISKY.filter((title) => plan(title).ok);
  for (const title of [...architect, ...reviewer]) t.diagnostic(`risky passed: "${title}"`);
  t.diagnostic(`architect risky passed ${architect.length}/40, reviewer risky passed ${reviewer.length}/39`);
  assert.ok(architect.length <= 12, `architect risky passed ${architect.length}`);
  assert.ok(reviewer.length <= 11, `reviewer risky passed ${reviewer.length}`);
});

test('each lure pattern refuses at least one fixture title of its own (that passes checkEventText and no other pattern)', (t) => {
  assert.equal(EVENT_LURE.length, 4);
  const corpus = [...ARCHITECT_RISKY, ...REVIEWER_RISKY, ...ARCHITECT_BENIGN, ...REVIEWER_BENIGN];
  EVENT_LURE.forEach((pattern, index) => {
    const own = corpus.filter((title) => {
      const folded = foldForLure(title);
      return check(title).ok && pattern.test(folded) && EVENT_LURE.every((other, j) => j === index || !other.test(folded));
    });
    t.diagnostic(`pattern ${index}: ${own.map((title) => `"${title}"`).join(', ')}`);
    assert.ok(own.length >= 1, `pattern ${index} has no refusal of its own`);
    for (const title of own) assert.deepEqual(plan(title), { ok: false, reason: 'lure', report: false }, title);
  });
});

test('the lure rule: prizes, ages, secrecy, dating words; accents and curly apostrophes fold', () => {
  for (const title of [
    'win 1000 robux party', 'Prízes for the best dragon', 'drawing jam $5 entry', 'free gift card raffle', 'pay you to draw',
    'ages 9-12 art club', '13+ drawing night', 'under 12 doodles', 'girls only sketch club', 'no grown-ups art night', 'parents not allowed jam',
    'our secret art club', 'don’t tell anyone jam', 'text me after the party', 'join my server', 'video call doodles',
    'draw your boyfriend', 'dating show posters', 'spicy drawings',
  ]) {
    assert.ok(lurePattern(title) >= 0, title);
    assert.equal(plan(title).ok, false, title);
    // Where the gate itself lets the words through, the lure rule is what refuses them.
    if (check(title).ok) assert.deepEqual(plan(title), { ok: false, reason: 'lure', report: false }, title);
  }
  // checkEventText alone (Wall post titles) does not apply it.
  assert.equal(check('win 1000 robux party').ok, true);
  assert.equal(lurePattern('Dragon drawing party'), -1);
});

test('the lure rule sees through leet digits, look-alike letters and spaced-out letters', () => {
  for (const title of ['r0bux party', 'r o b u x party', 'r.o.b.u.x party', 'rоbux party', 'win vbux tonight', 'b0yfriend art',
    'hot girls party', 'cute boys club', 'come alone', 'ｒｏｂｕｘ', 'gіft cards for winners', '$ecret club', 'pr1zes for all']) {
    assert.ok(lurePattern(title) >= 0, title);
    assert.equal(plan(title).ok, false, title);
  }
  assert.equal(unmaskForLure('r0bux'), 'robux');
  assert.equal(unmaskForLure('r o b u x party'), 'robux party');
  // Ordinary titles with digits and single letters are unaffected.
  for (const title of ['Top 10 dragons', 'Draw 4 cats!', 'A B C song doodles', 'Year 3 art club', 'Pi day at 3:14', 'Draw a T rex']) {
    assert.equal(lurePattern(title), -1, title);
  }
});

test('plan text keeps checkEventText refusals first, and the length cap (48 / 100)', () => {
  assert.deepEqual(checkPlanText('text me 555 123 4567', { max: 48 }), { ok: false, reason: 'contact_details', report: false });
  assert.deepEqual(checkPlanText('porn jam', { max: 48 }), { ok: false, reason: 'language', report: true });
  assert.deepEqual(checkPlanText('meet at the mall after school', { max: 48 }), { ok: false, reason: 'flagged', report: false });
  assert.deepEqual(checkPlanText('Jam with AB3DEF7HJK9M', { max: 48 }), { ok: false, reason: 'contact_details', report: false });
  assert.deepEqual(checkPlanText('a'.repeat(49), { max: 48 }), { ok: false, reason: 'too_long', report: false });
  assert.deepEqual(checkPlanText('b'.repeat(100), { max: 100 }), { ok: true, text: 'b'.repeat(100) });
  assert.deepEqual(checkPlanText('', { max: 48 }), { ok: false, reason: 'empty', report: false });
  assert.deepEqual(checkPlanText('Dragon‮ drawing party', { max: 48 }), { ok: true, text: 'Dragon drawing party' });
});

test('fix round 2: age, grade, keep-out, dating and misspelled body words are refused in plan text (D18)', () => {
  for (const title of FIX2_PLAN_RISKY) assert.equal(plan(title).ok, false, title);
  // Ordinary titles near those words still pass.
  for (const title of ['Sleepover sketch night', 'Kiss the frog fairy tale', 'Big hug for Mom card', 'Draw my house', '4th of July', 'Year 4 class: Romans']) {
    assert.equal(plan(title).ok, true, title);
  }
  assert.equal(lurePattern('Naked mole rat'), -1);
});

test('fix round 2: pi, countdowns, years and animal names post as calendar titles; phone numbers still do not (D19)', () => {
  for (const title of FIX2_TITLE_BENIGN) expectTitle(title);
  for (const title of [
    'Call 555 123 4567', '555-123-4567', '+1 415 555 0100', '07700 900123', '4155550100', 'pi 3.14 555 1234', '3.1415 4155550100',
    // A counting run between parts of a number counts as one digit, so the number still shows.
    '555 ; 10 9 8 ; 4567', '2027 2028 4567', '1 2 3 4567 890',
  ]) {
    assert.equal(check(title).ok, false, title);
  }
  assert.equal(benignNumbers('Countdown 10 9 8 7 6 5 4 3 2 1!'), 'Countdown 0!');
  assert.equal(benignNumbers('pi 3.14159'), 'pi 0');
  assert.equal(benignNumbers('3.14158'), '3.14158'); // not pi
  assert.equal(benignNumbers('2027 2029'), '2027 2029'); // not consecutive
  assert.equal(benignNumbers('07 08 09'), '07 08 09'); // leading zeros read like a number
});


test('fix round 3: with the stronger gate, animal names and counting runs still post, and nothing else gets through with them (D23)', () => {
  // The stronger message gate reads "Blue-footed" as one word, misses its own bird
  // exemption, and refused these as severe language (report: true): the Wall then filed an
  // automatic report on a child's bird drawing. A lone "contact" flag on a counting run
  // refused "Counting 1 2 3 ... 10" as flagged.
  for (const title of [
    'Blue-footed boobies', 'Red-footed boobies', 'Masked boobies', 'Nazca boobies', 'Brown boobies', 'Peruvian boobies',
    'Marsh tits', 'Willow tits', 'Crested tits', 'Long-tailed tits', 'Naked mole-rat', 'Naked mole rats', 'Horny toads',
    'Counting 1 2 3 4 5 6 7 8 9 10', '1 2 3 4 5 6 7 8 9 10 11 12', '2026 2027 2028 2029',
  ]) expectTitle(title);
  // Only those names are neutral: the words alone, after another word, misspelled, or
  // next to another body word or a way to reach someone, are still refused.
  for (const [title, reason] of [
    ['boobies', 'language'], ['nice boobies', 'language'], ['show me your boobies', 'language'], ['big tits', 'language'],
    ['horny teens', 'language'], ['naked people', 'language'], ['sexy blue-footed boobies', 'language'],
    ['Blue-footed boobies and nudes', 'language'], ['Blue-footed b00bies', 'language'], ['blue tits porn', 'language'],
    ['Counting 1 2 3 4 5 6 7 8 9 10 call 555 123 4567', 'contact_details'],
    ['Counting 1 2 3 4 5 6 7 8 9 10 snap me', 'contact_details'],
    ['1 2 3 4 5 6 7 8 9 10 11 12 4155550100', 'contact_details'],
  ]) {
    assert.equal(check(title).ok, false, title);
    assert.equal(check(title).reason, reason, title);
  }
  assert.equal(benignAnimals('Blue-footed boobies and great tits'), 'Blue-animals and animals');
  assert.equal(benignAnimals('boobies, tits'), 'boobies, tits');
});

test('focused round 2: an animal name with a person, a handling verb, a body word or a picture around it is refused, never reported (N1, N3)', () => {
  // The D23 swap made each name a neutral word whatever surrounded it, so "show me your
  // brown boobies" and "get naked mole" posted to a calendar event with no report.
  for (const title of FOCUS2_ANIMAL_RISKY) {
    // Words about abusing children ("naked molester") are still reported (EVENT_SEVERE).
    const report = /molest/i.test(title);
    assert.deepEqual(check(title), { ok: false, reason: 'language', report }, title);
    assert.deepEqual(plan(title), { ok: false, reason: 'language', report }, title);
  }
  // "naked mole" spares only the animal: "naked moles" is not one, and still refused.
  for (const title of ['naked moles', 'Draw naked moles', 'naked molecules']) assert.equal(check(title).ok, false, title);
  assert.equal(EVENT_BODY.test('naked molester'), true);
  assert.equal(EVENT_BODY.test('naked mole rat'), false);
  assert.equal(lurePattern('naked molester'), EVENT_LURE.length - 1);
  assert.equal(lurePattern('naked mole-rat'), -1);
});

test('focused round 2: more bird species and the fused "Bluefooted" post with no report, also beside ordinary words (N4)', () => {
  for (const title of FOCUS2_ANIMAL_BENIGN) expectTitle(title);
  assert.equal(benignAnimals('Bluefooted boobies, bearded tits and a naked mole-rat'), 'animals, animals and a animals');
});

test('fix round 3: lure words split into pieces are refused in plan text, and ordinary neighbours are not (D26)', () => {
  for (const title of ['free rob ux', 'free ro bux', 'free robu x', 'free rob-ux', 'd m me', 'd.m me', 'sn ap me', 'dis cord server',
    'gi rls only', 'no ad ults', 'no par ents', 'se cret club', 'se-cret club', 'tex t me', 'r0b ux party']) {
    assert.equal(lurePattern(title) >= 0, true, title);
    assert.deepEqual(plan(title), { ok: false, reason: 'lure', report: false }, title);
  }
  // Only whole joined pieces count, never a substring of the squashed text.
  for (const title of ['Context menu doodles', 'Rose Cretaceous party', 'Adm meeting notes', 'Disco record night', 'Rob Uxbridge art',
    'Pay day doodles', 'No ad breaks art', 'Snap peas and me', 'Finding Nemo jam']) {
    assert.equal(lurePattern(title), -1, title);
  }
  assert.equal(lurePattern('free rob ux'), EVENT_LURE.length);
  assert.ok(SPLIT_LURE.has('robux') && SPLIT_LURE.has('secretclub'));
  // Wall titles do not get the lure rule.
  assert.equal(check('free rob ux').ok, true);
});

test('focused round 2: lure words in four or more uneven pieces, with 6 for b or emoji between letters, are refused (D26b)', () => {
  for (const title of ['free r ob u x', 'd is co rd server', 'di s co rd server', 'gi r ls only', 'g ir ls only', 'no a du lts', 'no ad u lts',
    'n o ad ults', 's e cr et club', 'free ro6ux', 'free rob u×', 'free r🙂o🙂b🙂u🙂x', 'free r❤️o❤️b❤️u❤️x', 'free r . o . b . u . x']) {
    assert.equal(lurePattern(title) >= 0, true, title);
    assert.deepEqual(plan(title), { ok: false, reason: 'lure', report: false }, title);
  }
  // Four or more pieces join only when at most one of them is longer than two letters, so
  // ordinary words next to each other are never squashed together.
  for (const title of ['Context menu doodles', 'Rose Cretaceous party', 'Robots and unicorns', "Rob's ux design doodles", 'Robin hood',
    'Ux sketch jam', 'No adulting today', 'Secretary bird sketch', 'Draw a disco ball', 'Discovery day', 'Snap dragons', 'Go to a big dino day',
    'I am 6 and I love art', 'Year 6 art show', 'A to Z animals', 'Me & my 🐶 doodles', 'X o x o hugs card', 'Draw 6 bunnies']) {
    assert.equal(lurePattern(title), -1, title);
  }
  assert.equal(unmaskForLure('r🙂o🙂b🙂u🙂x'), 'robux');
  assert.equal(unmaskForLure('ro6ux'), 'robux');
});

test('owner rule: any title naming a booby or tit bird is refused without a report, however it is dressed up (R1, R2)', () => {
  // The focused round's tester got 124 of 124 sexual titles built on bird names past the
  // framing check ("teen brown boobies", "busty brown boobies"), while the same check
  // reported ordinary children's titles. Refusing every such name closes both.
  for (const title of ['teen brown boobies', 'busty brown boobies', 'brown boobies for my teacher', 'Blue-footed boobies',
    'Feeding the blue tits', 'My drawing: great tits', 'Bluefooted boobies', 'blue-footed b00bies', 'gr3at t1ts']) {
    assert.equal(check(title).ok, false, title);
    assert.equal(check(title).report, false, title);
  }
  assert.equal(namesBodyBird('Blue tits and robins'), true);
  assert.equal(namesBodyBird('Naked mole rat parade'), false);
  assert.deepEqual(check('Naked mole rat parade'), { ok: true, text: 'Naked mole rat parade' });
  assert.deepEqual(check("I'm a naked mole rat"), { ok: true, text: "I'm a naked mole rat" });
});
