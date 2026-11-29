/* eslint-env node */
// The Advent Calendar's content (server/advent2026.json) and art directions
// (server/adventPrompts.js), docs/specs/advent.md 4.2, 4.3 and D3/D18: the 25
// owner-written days pass the same local checks as any coloring prompt, every
// style is used, no real artist is named anywhere (content, prompts, copy), and
// nothing under src/ imports the content file.
//
//   node --test test/advent-content.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  ARTIST_NAMES, STYLE_DIRECTIONS, STYLES, adventRequest, loadAdventContent, namesAnArtist, validateAdventContent,
} from '../server/adventPrompts.js';
import { checkColoringPrompt } from '../server/coloringPromptRules.js';
import { scan } from '../server/moderation/textFilter.js';
import { getColoringRecipe } from '../src/data/aiColoring.js';
import { STYLE_LABELS } from '../src/data/advent.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const raw = JSON.parse(readFileSync(join(ROOT, 'server', 'advent2026.json'), 'utf8'));

test('the content file passes every 4.2 rule', () => {
  const content = loadAdventContent();
  assert.equal(content.ok, true, content.error);
  assert.equal(content.days.length, 25);
  assert.equal(raw.version, 1);
  assert.equal(raw.year, 2026);
  const counts = {};
  raw.days.forEach((entry, index) => {
    assert.deepEqual(Object.keys(entry).sort(), ['day', 'idea', 'scene', 'style', 'title']);
    assert.equal(entry.day, index + 1);
    assert.ok(STYLES.includes(entry.style), entry.style);
    counts[entry.style] = (counts[entry.style] || 0) + 1;
    assert.ok(entry.title.length >= 1 && entry.title.length <= 48, `title ${entry.day}`);
    assert.ok(entry.idea.length >= 1 && entry.idea.length <= 120, `idea ${entry.day}`);
    assert.ok(entry.scene.length >= 1 && entry.scene.length <= 300, `scene ${entry.day}`);
    assert.equal(checkColoringPrompt(entry.scene), null, `scene ${entry.day}`);
    for (const field of ['title', 'idea', 'scene']) assert.equal(scan(entry[field]).hit, false, `${field} ${entry.day}`);
    assert.ok(getColoringRecipe({ prompt: entry.scene, detail: STYLE_DIRECTIONS[entry.style].detail }), `recipe ${entry.day}`);
  });
  for (const style of STYLES) assert.ok(counts[style] >= 4, `${style} used ${counts[style]} times`);
  assert.deepEqual(counts, { cute: 9, geometric: 5, landscape: 5, intricate: 6 });
  assert.deepEqual(Object.keys(STYLE_LABELS).sort(), [...STYLES].sort());
});

test('a bad content document is refused, never thrown', () => {
  const good = structuredClone(raw);
  assert.equal(validateAdventContent(good).ok, true);
  const broken = [
    (d) => { d.days.pop(); },
    (d) => { d.days[3].day = 5; },
    (d) => { d.days[0].style = 'painterly'; },
    (d) => { d.days[0].title = 'x'.repeat(49); },
    (d) => { d.days[0].idea = ''; },
    (d) => { d.days[0].scene = 'y'.repeat(301); },
    (d) => { d.days[0].scene = 'A snowman smoking a cigarette'; },
    (d) => { d.days[0].title = 'A snowy scene by Bob Ross'; },
    (d) => { d.days[0].scene = 'A fox in the style of a famous painter'; },
    (d) => { d.days[0].extra = 1; },
    (d) => { d.year = 2027; },
    (d) => { for (const entry of d.days) if (entry.style === 'geometric') entry.style = 'cute'; },
  ];
  for (const change of broken) {
    const doc = structuredClone(raw);
    change(doc);
    assert.equal(validateAdventContent(doc).ok, false, change.toString());
  }
  assert.equal(validateAdventContent(null).ok, false);
  assert.deepEqual(loadAdventContent(join(ROOT, 'no-such-file.json')), { ok: false, error: 'unreadable' });
});

test('adventRequest gives each style its detail and art direction', () => {
  const content = loadAdventContent();
  for (const entry of content.days) {
    const request = adventRequest(entry.day, content);
    const direction = STYLE_DIRECTIONS[entry.style];
    assert.deepEqual(request, { input: { prompt: entry.scene, detail: direction.detail }, artDirection: { lead: direction.lead, complexity: direction.complexity } });
  }
  assert.equal(STYLE_DIRECTIONS.cute.detail, 'simple');
  for (const style of ['landscape', 'geometric', 'intricate']) assert.equal(STYLE_DIRECTIONS[style].detail, 'detailed');
  assert.throws(() => adventRequest(1, { ok: false }), { code: 'no_content' });
  assert.throws(() => adventRequest(26, content), { code: 'no_content' });
  for (const direction of Object.values(STYLE_DIRECTIONS)) {
    assert.ok(direction.lead.length <= 600 && direction.complexity.length <= 400);
    assert.ok(direction.lead.startsWith('Draw an original'));
  }
});

// Every file the advent feature added to the client, found by name so new ones are scanned too.
function clientFiles() {
  const out = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(full);
    }
  };
  walk(join(ROOT, 'src'));
  return out;
}
const isAdventClientFile = (file) => /(?:^|\/)(?:Advent[A-Za-z]*\.jsx|AdminAdvent\.jsx|AdminSeason\.jsx|Season[A-Za-z]*\.jsx|advent[A-Za-z]*\.(?:js|css)|season(?:-[a-z]+)?\.(?:js|css)|useSeason\.js|adventLocal\.js|adventWraps\.js)$/.test(relative(ROOT, file));

test('no real artist is named in the content, the prompts or the advent client files', () => {
  assert.ok(ARTIST_NAMES.includes('Bob Ross') && ARTIST_NAMES.includes('Charley Harper'));
  const files = [join(ROOT, 'server', 'advent2026.json'), join(ROOT, 'server', 'adventPrompts.js'), join(ROOT, 'server', 'advent.js'),
    join(ROOT, 'server', 'adventStore.js'), join(ROOT, 'scripts', 'advent-generate.mjs'), ...clientFiles().filter(isAdventClientFile)];
  let scanned = 0;
  for (const file of files) {
    let text;
    try { text = readFileSync(file, 'utf8'); } catch { continue; } // a file a later step adds
    // adventPrompts.js holds the list itself, between two markers.
    text = text.replace(/\/\/ artist-names:begin[\s\S]*?\/\/ artist-names:end/, '');
    assert.equal(namesAnArtist(text), false, relative(ROOT, file));
    scanned++;
  }
  assert.ok(scanned >= 3);
  // The matcher itself: whole words, any case, and "in the style of".
  assert.equal(namesAnArtist('a bob ross landscape'), true);
  assert.equal(namesAnArtist('Like HARPER'), true);
  assert.equal(namesAnArtist('across the frozen lake'), false, 'across is not Ross');
  assert.equal(namesAnArtist('sharper lines'), false);
  assert.equal(namesAnArtist('drawn in the style of nobody'), true);
});

test('nothing under src/ mentions or imports the content file', () => {
  for (const file of clientFiles()) {
    if (!/\.(?:jsx?|mjs|json|css|html)$/.test(file)) continue;
    assert.equal(readFileSync(file, 'utf8').includes('advent2026'), false, relative(ROOT, file));
  }
});
