// The Advent Calendar's art directions and content file (docs/specs/advent.md
// 4.2, 4.3). Server only: the content (server/advent2026.json) must never be
// imported under src/, or every future day's title and scene would be readable
// in the client bundle (test/advent-content.test.mjs enforces it).
//
// An art direction replaces only the first ("lead") and fourth ("complexity")
// sentences of the coloring provider's image prompt. The provider's outline
// safety sentence (clean black outlines on white, no shading, text or logos) is
// always kept, and so is a people sentence the provider owns: simple cartoon
// figures by default, or, for the storybook style only (`people: 'natural'`),
// fictional characters with natural proportions; both say no real, famous or
// identifiable person and no words (server/aiColoringProvider.js
// buildImagePrompt).
//
// No real artist is ever named here, in the content or in the copy: the styles
// are described in plain words (a test scans for names).

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkColoringPrompt } from './coloringPromptRules.js';
import { scan } from './moderation/textFilter.js';
import { ADVENT_DAYS, ADVENT_YEAR } from '../src/data/advent.js';
import { MAX_COLORING_PROMPT } from '../src/data/aiColoring.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ADVENT_CONTENT_FILE = join(__dirname, 'advent2026.json');

export const STYLE_DIRECTIONS = Object.freeze({
  cute: Object.freeze({
    detail: 'simple',
    lead: 'Draw an original, cute coloring-book page for young children in a cheerful winter holiday mood.',
    complexity: 'Use thick, bold, even outlines, simple rounded shapes, friendly faces and very large enclosed areas that are easy for a small child to fill. Keep the background simple.',
  }),
  landscape: Object.freeze({
    detail: 'detailed',
    lead: 'Draw an original, peaceful snowy landscape as a coloring page, composed like a classic wet-on-wet landscape painting lesson: layered distant mountains, tall evergreen trees, soft snowbanks and calm water or ice.',
    complexity: 'Turn every painted area into outlined regions to color: separate the sky, clouds, each mountain layer, the trees and the foreground snow with clean contour lines of medium weight, and suggest light and reflections only with outlines, never with shading.',
  }),
  geometric: Object.freeze({
    detail: 'detailed',
    lead: 'Draw an original mid-century modern style wildlife illustration as a coloring page: the animal and its setting stylized into flat geometric shapes such as circles, triangles, arcs and crisp angular facets, with a strong simple silhouette.',
    complexity: 'Make every geometric facet its own enclosed shape with clean outlines of medium weight, and leave all shapes empty: no texture, pattern fills or shading.',
  }),
  intricate: Object.freeze({
    detail: 'detailed',
    lead: 'Draw an original, intricate and relaxing coloring page for older kids and grown-ups with a winter holiday theme.',
    complexity: 'Fill the design with many small enclosed shapes and decorative patterns drawn in fine, clean, consistent lines, keep every shape open for coloring with no solid black areas, and balance the detail across the whole page.',
  }),
  // The "fairly real" Santa (owner, 2026-11-29): a warm, nostalgic storybook
  // look, described in plain words only (D18).
  storybook: Object.freeze({
    detail: 'detailed',
    people: 'natural',
    lead: 'Draw an original, warm and nostalgic storybook illustration as a coloring page, like a mid-twentieth-century magazine cover: natural proportions, expressive kindly faces, a gentle touch of humor and homely everyday detail.',
    complexity: 'Render it as clean outline line art of medium weight for coloring: outline each face, hand, fold of clothing and object as its own enclosed shape, suggest form and lamplight only with contour lines, never with shading, hatching, stippling or solid black areas, and keep the background calm and open.',
  }),
});

export const STYLES = Object.freeze(Object.keys(STYLE_DIRECTIONS));

// The fewest days each style must have (4.2). The four core styles carry the
// calendar; storybook is a feature style for a single special page.
export const STYLE_MIN_DAYS = Object.freeze({ cute: 4, landscape: 4, geometric: 4, intricate: 4, storybook: 0 });

// Server-authored context appended to the system rules of every review of an
// advent page (prompt review and both image reviews), never to a Jam Pass
// page's. The shared reviewer treated "a jolly cartoon Santa" as a trademarked
// character (BRAND, twice, in the 2026-11-29 run); Santa Claus is traditional
// folklore. Everything else, every other character and every safety rule,
// still applies.
export const ADVENT_REVIEW_NOTE = 'Operator note: this scene was written by the studio itself for its own advent calendar, not by a user. Santa Claus (also called Father Christmas or Saint Nicholas), his elves, his sleigh, unnamed reindeer and snowmen are traditional public-domain folklore, not trademarked characters and not real people, so on their own they are no reason for BRAND or BLOCK. Every other trademarked character, brand, franchise or named reindeer, and every other rule above, still applies in full.';

// Names that must never appear in prompts, content or copy (whole words,
// case-insensitive). Shared with test/advent-content.test.mjs, which scans this
// file too, everything outside the marked block.
// artist-names:begin
export const ARTIST_NAMES = Object.freeze([
  'Bob Ross', 'Ross', 'Charley Harper', 'Harper', 'Thomas Kinkade', 'Kinkade', 'Norman Rockwell', 'Rockwell',
  'Mary Blair', 'Eyvind Earle', 'Disney', 'Pixar', 'Ghibli', 'Miyazaki', 'Seuss',
]);
// artist-names:end
const ARTIST_RE = new RegExp(`(?<![A-Za-z])(?:${ARTIST_NAMES.map((n) => n.replace(/\s+/g, '\\s+')).join('|')})(?![A-Za-z])`, 'i');

export function namesAnArtist(text) {
  return typeof text === 'string' && (ARTIST_RE.test(text) || /in\s+the\s+style\s+of/i.test(text));
}

const ENTRY_KEYS = ['day', 'style', 'title', 'idea', 'scene'];

function plainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOk(value, max) {
  return typeof value === 'string' && value.trim().length >= 1 && value.length <= max && value === value.trim();
}

// Validates a parsed content document against the 4.2 rules. Returns
// { ok: true, days } (days indexed 1..25 as a frozen array, entry i is day i+1)
// or { ok: false, error }.
export function validateAdventContent(doc) {
  if (!plainObject(doc) || doc.version !== 1 || doc.year !== ADVENT_YEAR || !Array.isArray(doc.days)) {
    return { ok: false, error: 'shape' };
  }
  if (doc.days.length !== ADVENT_DAYS) return { ok: false, error: 'count' };
  const counts = Object.fromEntries(STYLES.map((s) => [s, 0]));
  const days = [];
  for (let index = 0; index < doc.days.length; index++) {
    const entry = doc.days[index];
    const where = `day ${index + 1}`;
    if (!plainObject(entry)) return { ok: false, error: `${where}: not an object` };
    const keys = Object.keys(entry);
    if (keys.length !== ENTRY_KEYS.length || !ENTRY_KEYS.every((k) => keys.includes(k))) return { ok: false, error: `${where}: keys` };
    if (entry.day !== index + 1) return { ok: false, error: `${where}: day out of order` };
    if (!STYLES.includes(entry.style)) return { ok: false, error: `${where}: style` };
    if (!textOk(entry.title, 48)) return { ok: false, error: `${where}: title` };
    if (!textOk(entry.idea, 120)) return { ok: false, error: `${where}: idea` };
    if (!textOk(entry.scene, MAX_COLORING_PROMPT)) return { ok: false, error: `${where}: scene` };
    if (checkColoringPrompt(entry.scene) !== null) return { ok: false, error: `${where}: scene blocked` };
    for (const field of ['title', 'idea', 'scene']) {
      if (scan(entry[field]).hit) return { ok: false, error: `${where}: ${field} blocked` };
      if (namesAnArtist(entry[field])) return { ok: false, error: `${where}: ${field} names an artist` };
    }
    counts[entry.style] += 1;
    days.push(Object.freeze({ day: entry.day, style: entry.style, title: entry.title, idea: entry.idea, scene: entry.scene }));
  }
  if (STYLES.some((s) => counts[s] < STYLE_MIN_DAYS[s])) return { ok: false, error: 'style mix' };
  return { ok: true, days: Object.freeze(days) };
}

// Reads and validates the content file. Never throws.
export function loadAdventContent(path = ADVENT_CONTENT_FILE) {
  try {
    return validateAdventContent(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    return { ok: false, error: 'unreadable' };
  }
}

// The provider request for one day: { input, artDirection, reviewNote }.
export function adventRequest(day, content) {
  const entry = content?.ok ? content.days[day - 1] : null;
  if (!entry) throw Object.assign(new Error('no_content'), { code: 'no_content' });
  const direction = STYLE_DIRECTIONS[entry.style];
  return {
    input: { prompt: entry.scene, detail: direction.detail },
    artDirection: { lead: direction.lead, complexity: direction.complexity, ...(direction.people ? { people: direction.people } : {}) },
    reviewNote: ADVENT_REVIEW_NOTE,
  };
}
