// The homepage centrepiece: the headline is a coloring page, and a handful of
// painters color it in together while you watch. It is a real canvas, so a
// visitor can pick a marker and join in before they ever open a room.
//
// The painters are scripted demo bots and the caption says so (no invented
// people or live counts, see DESIGN-DIRECTION.md), and so does every name
// tag. The plan is seeded and replayable, which lets a resize fast-forward to
// the same moment and lets reduced-motion visitors and the Curator preview get
// the finished poster.
//
// How the bots move: every letter is coloured with loops that follow the
// letter's own outline and work inward (posterStrokes.js), never with a
// back-and-forth scan. Who paints what, and what a marker's travel costs, is
// decided in posterPlan.js.
//
// Between headlines the bots paint a picture (posterPictures.js): their own
// Mona Lisa, or one of our coloring pages. A picture is a stroke plan worked
// out in advance and fetched only once the poster has been watched for a few
// seconds; if it is not there in time, or anything about it is wrong, the
// poster simply goes on to the next headline.

import { useEffect, useRef, useState } from 'react';
import { BOTS } from '../data/bots';
import { selectPosterPictures } from '../data/posterPictures';
import { localParts } from '../data/advent';
import { readSeasonOverride, seasonActive } from '../data/season';
import { QUANTUM, curvePoint, flattenPainter, nextPicture, schedulePainters } from '../utils/posterPlan';
import { boxSpiral, clipBand, distanceField, layeredFill, pathLength, seeded, smooth } from '../utils/posterStrokes';
import { sheetFullUrl } from '../utils/sheetAssets';
import './jam-poster.css';

const FONT = 'Anton, Impact, "Haettenschweiler", "Arial Narrow Bold", sans-serif';
const INK = '#181916';
const VISITOR_INKS = [
  { name: 'Black', value: '#181916' },
  { name: 'Red', value: '#e7472d' },
  { name: 'Blue', value: '#3d8bf2' },
  { name: 'Pink', value: '#ff5fa2' },
];
// After the page's own headline, the poster keeps changing: each round the
// bots get a new line to color and a fresh batch of freestyle doodles.
const MORE_HEADLINES = [
  ['Make a mess', 'together.'],
  ['Doodle with', 'a friend.'],
  ['Paint one', 'big picture.'],
  ['Scribble', 'out loud.'],
];
const HOLD_MS = 9000;
const PACE = 1.75; // marker speed, in headline heights per second
const PREPARE_AFTER_S = 4; // seconds of watched painting before the next round is got ready
const SETTLE_MS = 120; // a resize replays the strokes once the width has been still this long
const GLYPH_CELL = 72; // px: the size letters are rasterised at to work out their fill (a larger cell colours no better and starts the first round later)
const LETTER_BRUSH = 0.09; // marker width for letters, in em
const LETTER_TOUCH = 0.04; // the finer marker that closes what the first one left (at 0.05 the W, M, N and Y kept visible slivers)
const SLICE_MS = 16; // working out letter fills: no new letter is begun in a task that has already run this long
const LOAD_TIMEOUT_MS = 12000; // a picture that has not arrived by then is passed over
const PROBE_TIMEOUT_MS = 4000; // how long the question "is the real sheet there?" may take
const FIRST = { kind: 'headline', index: 0 }; // the round that shows the page's own headline

// Phones get one or two short words per line so every line can be poster-sized.
function rowsFor(lines, narrow) {
  const upper = lines.map(line => line.toUpperCase().trim()).filter(Boolean);
  if (!narrow) return upper;
  const rows = [];
  for (const line of upper) {
    let row = '';
    for (const word of line.split(/\s+/)) {
      if (row && (row + ' ' + word).length > 8) { rows.push(row); row = word; }
      else row = row ? row + ' ' + word : word;
    }
    if (row) rows.push(row);
  }
  return rows;
}

// One entry per visible character: its advance box and where its pen starts.
// `x` is the pen position (kerning before the glyph included), so a fill worked
// out for the character alone lands exactly on the character in the row.
// A row in a joined or right-to-left script is printed as one piece, and a
// letter's own outline says nothing about where it lands in it: such a row is
// cut into plain boxes side by side instead (no character, so no outline: the
// loop fallback colours each box, and the mask keeps the colour in the letters).
function glyphsFor(ctx, rows) {
  const glyphs = [];
  for (const row of rows) {
    ctx.font = `400 ${row.size}px ${FONT}`;
    const whole = /[\u0590-\u08ff\ufb1d-\ufefc]/.test(row.text) && ctx.measureText(row.text);
    let before = '';
    for (const char of row.text) {
      before += char;
      if (!whole && !char.trim()) continue; // (a space inside a row printed as a whole is a box like any other: nobody knows where it lands)
      const box = whole || ctx.measureText(char);
      const top = box.actualBoundingBoxAscent || row.capHeight;
      const w = whole ? (row.width * char.length) / row.text.length : box.width;
      glyphs.push({
        char: whole ? '' : char,
        x: row.x + (whole ? (row.width * before.length) / row.text.length : ctx.measureText(before).width) - w,
        y: row.baseline - top,
        w,
        h: top + (box.actualBoundingBoxDescent || 0),
        size: row.size,
        baseline: row.baseline,
      });
    }
  }
  return glyphs;
}

function layout(ctx, lines, width, shrink = 1) {
  const narrow = width < 620;
  const rows = rowsFor(lines, narrow);
  const pad = Math.max(10, width * 0.025);
  const cap = width * (narrow ? 0.35 : 0.3);
  const placed = [];
  let y = 0;
  let sizes = 0;
  for (const text of rows) {
    ctx.font = `400 100px ${FONT}`;
    const size = Math.min(cap, ((width - pad * 2) / Math.max(1, ctx.measureText(text).width)) * 100) * shrink;
    ctx.font = `400 ${size}px ${FONT}`;
    const capHeight = ctx.measureText('H').actualBoundingBoxAscent || size * 0.73;
    if (!placed.length) y = size * 0.16;
    const baseline = y + capHeight;
    placed.push({ text, size, x: pad, baseline, width: ctx.measureText(text).width, capHeight });
    sizes += size;
    y = baseline + size * 0.17;
  }
  const mean = sizes / Math.max(1, placed.length);
  return { rows: placed, glyphs: glyphsFor(ctx, placed), width, height: Math.ceil(y + mean * 0.2), mean, narrow, face: fontReady() };
}

// ---- letter fills -------------------------------------------------------------
// The fill of a character is worked out once, in em units, and kept for the
// page's lifetime: a resize or a later round only scales it. A fill computed
// before the poster face arrived is not reused after it (the key carries the
// font state). A stored null means "no outline could be read": that letter
// gets the plain loop fallback.
const glyphCache = new Map();
const fontReady = () => (document.fonts?.check ? document.fonts.check('400 100px Anton') : true);
const glyphKey = (char, ready = fontReady()) => char + '|' + ready;
// Smallest first: the first fills run before the browser has optimised the
// code, so they should be the cheap ones.
const charsOf = glyphs => [...new Set(glyphs.slice().sort((a, b) => a.w * a.h - b.w * b.h).map(glyph => glyph.char))];
const charsOfLines = lines => [...new Set(Array.from(lines.join('').toUpperCase()))].filter(char => char.trim());
const glyphsCached = (glyphs) => {
  const ready = fontReady();
  return glyphs.every(glyph => glyphCache.has(glyphKey(glyph.char, ready)));
};

function glyphFill(char) {
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const font = `400 ${GLYPH_CELL}px ${FONT}`;
    ctx.font = font;
    const box = ctx.measureText(char);
    const w = Math.ceil(box.actualBoundingBoxLeft + box.actualBoundingBoxRight) + 8;
    const h = Math.ceil(box.actualBoundingBoxAscent + box.actualBoundingBoxDescent) + 8;
    if (!(w > 8 && h > 8) || w > 640 || h > 640) return null;
    canvas.width = w;
    canvas.height = h;
    ctx.font = font;
    const penX = 4 + box.actualBoundingBoxLeft;
    const baseline = 4 + box.actualBoundingBoxAscent;
    ctx.fillText(char, penX, baseline);
    const pixels = ctx.getImageData(0, 0, w, h).data;
    const mask = new Uint8Array(w * h);
    let inside = 0;
    for (let i = 0; i < mask.length; i += 1) {
      if (pixels[i * 4 + 3] >= 128) { mask[i] = 1; inside += 1; }
    }
    // Canvas read-back blocked or a blank glyph: nothing to follow.
    if (inside < 0.08 * mask.length || inside > 0.92 * mask.length) return null;
    const dist = distanceField(mask, w, h);
    if (dist.max < 2) return null;
    const { strokes } = layeredFill(mask, w, h, [LETTER_BRUSH * GLYPH_CELL, LETTER_TOUCH * GLYPH_CELL], {
      dist, bleed: 0.011 * GLYPH_CELL, spacing: 0.3, ridge: 0.75, rand: seeded(char.codePointAt(0)), touch: { bridge: 3, minLength: 1.5 },
    });
    if (!strokes.length) return null;
    // Pixel centres to em units, relative to the pen position on the baseline.
    return strokes.map(stroke => ({
      width: stroke.width / GLYPH_CELL,
      points: stroke.points.map(([x, y]) => [(x + 0.5 - penX) / GLYPH_CELL, (y + 0.5 - baseline) / GLYPH_CELL]),
    }));
  } catch {
    return null;
  }
}

// Works out the missing fills in short tasks, so a long headline never blocks
// the page. The caller's own task is left alone; a task takes one character,
// and another only while it has run for less than SLICE_MS (on a slow device
// that is one character per task, on a fast one a few); whatever waits for the
// result runs in a task of its own. Plain timers, so a faked test clock drives
// it. Never rejects.
async function warmGlyphs(chars) {
  try {
    const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));
    let since = 0;
    let worked = false;
    for (const char of chars) {
      if (glyphCache.has(glyphKey(char))) continue;
      if (!worked || performance.now() - since >= SLICE_MS) {
        await nextTask();
        since = performance.now();
      }
      const key = glyphKey(char);
      if (!glyphCache.has(key)) glyphCache.set(key, glyphFill(char));
      worked = true;
    }
    if (worked) await nextTask();
  } catch { /* a letter without a fill uses the fallback */ }
}

// ---- pictures -----------------------------------------------------------------
// Which pictures this page view may show: the operator's switch (an attribute
// on <html>) and the visitor's Save-Data setting, read once.
const NO_PICTURES = [];
let pagePicturesMemo = null;
const pagePictures = () => {
  if (!pagePicturesMemo) {
    pagePicturesMemo = selectPosterPictures(document.documentElement.getAttribute('data-poster-pictures'), navigator.connection?.saveData === true);
  }
  return pagePicturesMemo;
};

// What is known about each picture, shared by every mount: id -> { status:
// 'loading' | 'ready' | 'failed', tries, scene, art, link }. No entry means
// it was never asked for ('idle'). scene is the decoded plan, art the line-art
// image of a coloring page (never attached to the document), link whether the
// real sheet can be opened from the caption.
const pictureCache = new Map();
const pictureStatus = entry => pictureCache.get(entry.id)?.status || 'idle';
const pictureWatchers = new Set(); // told whenever a load settles
// Reading a plan, placing a picture on the stage and turning it into jobs
// (posterPicture.js). Nothing needs them before a picture has arrived, so they
// are fetched with the first one.
let pictureKit = null;

const loadImage = src => new Promise((resolve, reject) => {
  const image = new Image();
  image.decoding = 'async';
  // Decoded before it is first drawn, so a round does not start with a decode.
  image.onload = () => { if (image.decode) image.decode().catch(() => {}).then(() => resolve(image)); else resolve(image); };
  image.onerror = reject;
  image.src = src;
});

// Is the real coloring page there to be opened? Only a 200 that is an image,
// in time, counts: the caption must never offer a link that leads to nothing.
async function probe(url) {
  let timer = 0;
  try {
    const control = new AbortController();
    timer = setTimeout(() => control.abort(), PROBE_TIMEOUT_MS);
    const response = await fetch(url, { method: 'HEAD', signal: control.signal });
    return response.status === 200 && /^image\//.test(response.headers.get('content-type') || '');
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// Fetches a picture's plan (and line art), checks it, and asks whether its
// real sheet can be opened. Never rejects: every path settles the cache entry.
async function loadPicture(entry) {
  const tries = (pictureCache.get(entry.id)?.tries || 0) + 1;
  pictureCache.set(entry.id, { status: 'loading', tries });
  let timer = 0;
  try {
    const [plan, art, kit, link] = await Promise.race([
      Promise.all([entry.load(), entry.art ? loadImage(entry.art) : null, pictureKit || import('../utils/posterPicture'),
        entry.sheetId ? probe(sheetFullUrl(entry.sheetId)) : false]),
      new Promise((_, reject) => { timer = setTimeout(reject, LOAD_TIMEOUT_MS); }),
    ]);
    pictureKit = kit;
    const scene = kit.decodePicture(plan.default);
    if (scene.id !== entry.id) throw new Error('id');
    pictureCache.set(entry.id, { status: 'ready', tries, scene, art, link });
  } catch {
    pictureCache.set(entry.id, { status: 'failed', tries });
  }
  clearTimeout(timer);
  try { for (const watcher of pictureWatchers) watcher(); } catch { /* a watcher's trouble is not the loader's */ }
}

// A loose wandering line, different every time.
function wander(rand) {
  const points = [];
  let x = 0.1 + rand() * 0.2;
  let y = 0.3 + rand() * 0.4;
  let heading = rand() * Math.PI * 2;
  for (let i = 0; i < 46; i += 1) {
    points.push([x, y]);
    heading += (rand() - 0.5) * 1.5;
    x = Math.min(0.97, Math.max(0.03, x + Math.cos(heading) * 0.07));
    y = Math.min(0.97, Math.max(0.03, y + Math.sin(heading) * 0.07));
  }
  return [smooth(points, 2)];
}

// Small margin drawings, as unit-box strokes.
const DOODLES = [
  () => [Array.from({ length: 11 }, (_, i) => {
    const angle = -Math.PI / 2 + (i * 4 * Math.PI) / 5;
    return [0.5 + Math.cos(angle) * 0.48, 0.52 + Math.sin(angle) * 0.48];
  }).filter((_, i) => i < 6)],
  () => [Array.from({ length: 40 }, (_, i) => {
    const t = i / 39;
    return [0.5 + Math.cos(t * 5.2 * Math.PI) * 0.46 * t, 0.5 + Math.sin(t * 5.2 * Math.PI) * 0.46 * t];
  })],
  () => [Array.from({ length: 33 }, (_, i) => {
    const t = (i / 32) * Math.PI * 2;
    return [0.5 + 0.03 * 16 * Math.sin(t) ** 3, 0.47 - 0.03 * (13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))];
  })],
  () => [
    Array.from({ length: 25 }, (_, i) => [0.5 + Math.cos((i / 24) * Math.PI * 2) * 0.24, 0.5 + Math.sin((i / 24) * Math.PI * 2) * 0.24]),
    ...Array.from({ length: 8 }, (_, i) => {
      const angle = (i / 8) * Math.PI * 2;
      return [[0.5 + Math.cos(angle) * 0.33, 0.5 + Math.sin(angle) * 0.33], [0.5 + Math.cos(angle) * 0.49, 0.5 + Math.sin(angle) * 0.49]];
    }),
  ],
  () => [
    Array.from({ length: 29 }, (_, i) => [0.5 + Math.cos((i / 28) * Math.PI * 2) * 0.46, 0.5 + Math.sin((i / 28) * Math.PI * 2) * 0.46]),
    [[0.34, 0.36], [0.35, 0.45]], [[0.65, 0.36], [0.66, 0.45]],
    Array.from({ length: 11 }, (_, i) => [0.27 + (i / 10) * 0.46, 0.6 + Math.sin((i / 10) * Math.PI) * 0.17]),
  ],
  // flower
  () => [Array.from({ length: 61 }, (_, i) => {
    const t = (i / 60) * Math.PI * 2;
    const r = 0.2 + 0.26 * Math.abs(Math.sin(t * 2.5));
    return [0.5 + Math.cos(t) * r, 0.5 + Math.sin(t) * r];
  })],
  // wave
  () => [Array.from({ length: 33 }, (_, i) => [0.03 + (i / 32) * 0.94, 0.5 + Math.sin((i / 32) * Math.PI * 4) * 0.24])],
  // cloud
  () => [Array.from({ length: 49 }, (_, i) => {
    const t = (i / 48) * Math.PI * 2;
    const r = 0.36 + 0.07 * Math.cos(t * 6);
    return [0.5 + Math.cos(t) * r * 1.25, 0.52 + Math.sin(t) * r * 0.72];
  })],
  // squiggly loops
  () => [Array.from({ length: 49 }, (_, i) => {
    const t = i / 48;
    return [0.1 + t * 0.8 + Math.cos(t * 8 * Math.PI) * 0.09, 0.5 + Math.sin(t * 8 * Math.PI) * 0.26];
  })],
];

// One hand-drawn rule beneath the final line: a single left-to-right wave that
// ends in a small curl looping back under itself.
function underline(row) {
  const { size } = row;
  const points = Array.from({ length: 25 }, (_, i) => {
    const t = i / 24;
    return [row.x + row.width * (0.02 + t * 0.93), row.baseline + size * 0.12 + Math.sin(t * 9) * size * 0.012 - t * size * 0.03];
  });
  const [endX, endY] = points[points.length - 1];
  const radius = size * 0.07;
  for (let i = 1; i <= 14; i += 1) {
    const angle = -Math.PI / 2 + (i / 14) * Math.PI * 1.75;
    points.push([endX + Math.cos(angle) * radius, endY + radius + Math.sin(angle) * radius]);
  }
  return points;
}

// A job is one thing a painter does without stopping (see posterPlan.js). The
// painter is chosen later, so a job names its colour by `paint`: 0 or 1 (that
// one of the painter's inks), 'tag' (the painter's tag colour) or a fixed
// '#rrggbb'. `bulge` and `pause` shape the hop to the job.
const inkOf = (painter, paint) => (paint === 'tag' ? painter.tag : typeof paint === 'number' ? painter.inks[paint] : paint);
const job = (layer, paint, strokes, rand) => ({ layer, paint, strokes, bulge: rand(), pause: rand() });
const doodle = (shapes, x, y, box, width, paint, rand) => job('top', paint,
  shapes.map(points => ({ width, points: points.map(([px, py]) => [x + px * box, y + py * box]) })), rand);

// Colouring one letter in: loops that follow its outline, outermost first.
// Some tall letters are shared by two painters, top and bottom.
function letterJobs(glyph, rand) {
  const fill = glyphCache.get(glyphKey(glyph.char));
  let strokes;
  if (fill) {
    strokes = fill.map(stroke => ({
      width: Math.max(3, stroke.width * glyph.size),
      points: stroke.points.map(([x, y]) => [glyph.x + x * glyph.size, glyph.baseline + y * glyph.size]),
    }));
  } else {
    const brush = Math.max(4, LETTER_BRUSH * glyph.size);
    strokes = [{ width: brush, points: boxSpiral(glyph, brush, rand) }];
  }
  // The same letter is not drawn the same way round every time.
  if (rand() < 0.5) strokes = strokes.map(stroke => ({ width: stroke.width, points: stroke.points.slice().reverse() }));
  if (glyph.h > glyph.size * 0.5 && rand() < 0.3) {
    const split = glyph.y + glyph.h * (0.42 + rand() * 0.16);
    // A cut can leave a sliver shorter than the marker is wide: not worth a pen-down.
    const solid = parts => parts.filter(stroke => pathLength(stroke.points) >= stroke.width * 0.5);
    const upper = solid(clipBand(strokes, -Infinity, split));
    const lower = solid(clipBand(strokes, split, Infinity));
    if (upper.length && lower.length) return [job('fill', 0, upper, rand), job('fill', 1, lower, rand)];
  }
  return [job('fill', rand() < 0.62 ? 0 : 1, strokes, rand)];
}

// Four name tags side by side need this much room; a narrower stage (every
// phone) parks them in two rows.
const oneRow = (widths, width) => widths.reduce((sum, w) => sum + w, 40) <= width;
// px kept clear under a picture's line of type on such a stage: the upper of
// two parked rows stands there while its tags fade, and the label of a painter
// colouring that line (it hangs 33 px below the marker) stays off the caption.
const PARK_STRIP = 36;

// Where the painters step aside when they have nothing to do, so the name tags
// do not cover the poster: along the bottom edge, where a label hangs below
// the stage, spaced by the tags' own widths so that no tag covers another
// one's "the bot". Two rows are laid like bricks: the upper labels sit just
// above the lower ones and a step to the right, clear of the lower pointers,
// under the last line of type (a picture round keeps PARK_STRIP free there).
// A painter that stands at its spot has its tag put away (placeTags).
function parkSpots(view, widths) {
  const spots = BOTS.map(() => [0, 0]);
  const y = view.height - 8;
  const place = (members) => {
    const free = view.width - members.reduce((sum, index) => sum + widths[index], 0);
    const gap = Math.max(0, free / (members.length + 1));
    let x = gap;
    for (const index of members) {
      spots[index] = [x, y];
      x += widths[index] + gap;
    }
  };
  const all = BOTS.map((_, index) => index);
  if (oneRow(widths, view.width)) place(all);
  else {
    place(all.filter(index => index % 2 === 0));
    // A label is 20 px tall and starts 13 px below and to the right of its pointer's tip.
    for (const index of all) if (index % 2) spots[index] = [Math.min(spots[index - 1][0] + 6, view.width - widths[index]), y - 22];
  }
  return spots;
}

// Hands the jobs to the four painters and turns each painter's list into the
// timed segments the engine animates.
function painters(view, phases, fillers, unit, tagWidths) {
  const starts = BOTS.map((_, index) => [view.width * (0.15 + index * 0.23), -30]);
  const parks = parkSpots(view, tagWidths);
  const { lists, barriers, makespan } = schedulePainters({ phases, fillers, starts, parks, unit });
  const bots = lists.map((items, index) => {
    for (const item of items) {
      if (item.job && item.job.paint !== undefined) item.job.color = inkOf(BOTS[index], item.job.paint);
    }
    const segments = flattenPainter(items, starts[index], parks[index], unit);
    return { segments, index: 0, used: 0, at: segments[0].from, park: parks[index] };
  });
  return { bots, barriers, makespan };
}

// Everything the painters do besides a picture, in the order it is offered:
// the letters, margin drawings, freestyle doodles and the underline. In a
// picture round nothing of it is ever placed on the paper. `unit` is the page
// headline's type size.
function fillerJobs(view, rand, unit) {
  const paper = view.picture?.box;
  // The picture above one line of type: no room for margin drawings or an underline.
  const stacked = paper && view.narrow;
  // What a freestyle doodle keeps clear of in a picture round: the paper and
  // its print shadow, the type, and the doodles already placed.
  const taken = paper ? [paper, ...view.rows.map(row => ({ x: row.x, y: row.baseline - row.capHeight, w: row.width, h: row.capHeight }))] : [];
  const fillers = [];
  const order = view.glyphs.map(glyph => ({ glyph, key: rand() })).sort((a, b) => a.key - b.key);
  for (const { glyph } of order) fillers.push(...letterJobs(glyph, rand));

  // Margin drawings wherever a line leaves room beside it (up to the paper).
  for (const row of stacked ? [] : view.rows) {
    const gap = (paper ? paper.x - 12 : view.width) - (row.x + row.width);
    const box = Math.min(gap * 0.7, row.capHeight * 0.78);
    if (box < 46) continue;
    const spot = { x: row.x + row.width + (gap - box) * 0.5, y: row.baseline - row.capHeight + (row.capHeight - box) * 0.5, w: box, h: box };
    if (paper) taken.push(spot);
    fillers.push(doodle(DOODLES[Math.floor(rand() * DOODLES.length)](), spot.x, spot.y, box, Math.max(3.5, box * 0.05), 'tag', rand));
  }

  // Freestyle: the painters also draw whatever, wherever. Kept small and thin
  // so the headline underneath stays readable. Beside a picture it is one
  // doodle each, never a speck (28 px at least) and never a loose line, and
  // only where a few tries find a clear spot: better none than one on the type.
  BOTS.forEach(() => {
    const count = paper ? 1 : 2 + Math.floor(rand() * 2);
    for (let i = 0; i < count; i += 1) {
      let spot = null;
      for (let tries = paper ? 12 : 1; tries && !spot; tries -= 1) {
        const box = Math.max(paper ? 28 : 0, unit * (0.2 + rand() * 0.2));
        const x = rand() * Math.max(1, view.width - box);
        const y = rand() * Math.max(1, view.height - box);
        if (taken.every(rect => x > rect.x + rect.w + 14 || x + box < rect.x - 14 || y > rect.y + rect.h + 14 || y + box < rect.y - 14)) spot = { x, y, w: box, h: box };
      }
      if (!spot) continue;
      if (paper) taken.push(spot);
      const shapes = !paper && rand() < 0.3 ? wander(rand) : DOODLES[Math.floor(rand() * DOODLES.length)]();
      fillers.push(doodle(shapes, spot.x, spot.y, spot.w, Math.max(3, spot.w * 0.055), rand() < 0.5 ? 'tag' : 0, rand));
    }
  });

  const last = view.rows[view.rows.length - 1];
  if (last && !stacked) fillers.push(job('top', '#e7472d', [{ width: Math.max(4, last.size * 0.035), points: underline(last) }], rand));
  return fillers;
}

// x: the holiday adapter (docs/specs/holiday.md 2.3), whose lights are a headline round's phases.
function headlineJobs(view, seed, tagWidths, x) {
  const { bots, barriers } = painters(view, x?.lights(view) || [], fillerJobs(view, seeded(seed), view.mean), view.mean, tagWidths);
  return { bots, barriers, rate: Math.max(1, view.mean * PACE) };
}

// A picture round: the plan's strokes scaled onto the paper, phase by phase,
// with the message's letters (and a few doodles off the paper) to fill the
// painters' spare time. `unit` is the page headline's type size, so the pace
// feels the same as in a headline round; the round is timed to the picture's
// own `seconds`, within half to twice that natural pace.
function pictureJobs(view, seed, tagWidths, unit) {
  const rand = seeded(seed);
  const { box, scene, entry } = view.picture;
  const phases = pictureKit.picturePhases(scene, box, entry.finale, rand, entry.beats);
  let fillers = fillerJobs(view, rand, unit);
  // A coloring page lasts as long as its round: the type is coloured in between its regions.
  if (phases.length < 2) ({ lists: phases[0], fillers } = pictureKit.spreadPicture(phases[0], fillers));
  const { bots, barriers, makespan } = painters(view, phases, fillers, unit, tagWidths);
  const natural = unit * PACE;
  return { bots, barriers, rate: Math.max(1, Math.min(2 * natural, Math.max(0.5 * natural, makespan / entry.seconds))) };
}

export default function JamPoster({ lines, preview = false, onNavigate }) {
  const frame = useRef(null);
  const fillCanvas = useRef(null);
  const topCanvas = useRef(null);
  const tags = useRef([]);
  const engine = useRef(null);
  const [paused, setPaused] = useState(false);
  const [joined, setJoined] = useState(false);
  const [ink, setInk] = useState(VISITOR_INKS[1].value);
  const [still, setStill] = useState(preview);
  const [shown, setShown] = useState('headline'); // what the stage shows: 'headline' or a picture's id
  const [links, setLinks] = useState({}); // picture id -> the real sheet can be opened
  const inkRef = useRef(ink);
  inkRef.current = ink;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const text = lines.join('\n');

  useEffect(() => {
    const host = frame.current;
    const fill = fillCanvas.current;
    const top = topCanvas.current;
    if (!host || !fill || !top) return undefined;
    const fillCtx = fill.getContext('2d');
    const topCtx = top.getContext('2d');
    if (!fillCtx || !topCtx) return undefined;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const headlines = [text.split('\n'), ...MORE_HEADLINES];
    let pictures = preview ? NO_PICTURES : pagePictures();
    // n counts rounds (odd ones are picture slots); round names what the
    // current one shows and cursor which picture is next; clock is the marker
    // travel spent in this round and rate its speed in px per second; barriers
    // are the clock values no painter may cross early (the ends of a picture's
    // phases; none in a headline round). waiting is the token of the start()
    // call the round is held for (0 = running): see hold().
    const state = {
      view: null, bots: [], n: 0, cursor: 0, round: FIRST, seed: 7, rate: 0, clock: 0, barriers: [], unit: 0,
      elapsed: 0, doneAt: 0, prepared: false, waiting: 0, token: 0, forward: 0, settle: 0, broken: false,
      visible: true, raf: 0, last: 0, strokes: [], disposed: false, fading: 0, calm: preview || motion.matches,
    };
    engine.current = state;
    // state.calm: the still poster (the Curator preview, reduced motion). Only
    // motionChanged ever asks the browser again.
    let tagWidths = BOTS.map(() => 110);
    let lastWidth = 0;
    let warmedFor = 0; // the start() token whose letters have been through the warm-up
    // In season, the holiday chunk's adapter adds the lights and the season's pictures (docs/specs/holiday.md 2.3).
    // Out of the start's way: it is fetched once round 0 has painted for a second (or a still poster is drawn),
    // so nothing of it runs before the first cursor moves, and the lights come with the next headline round.
    // The event tells the homepage's Jam Pass block to fetch it now too (useHoliday). replay: the round again.
    let xLoad = !preview && seasonActive(localParts(), readSeasonOverride());
    const joinX = () => {
      if (!xLoad) return;
      xLoad = false;
      window.dispatchEvent(new Event('xmas'));
      import('../holiday/holiday.js').then(m => { if (!state.disposed) state.x = m.poster({ host, state, paused: pausedRef, pictures, setPictures: list => { pictures = list; }, replay: () => start(state.elapsed) }); }).catch(() => {});
    };

    // Holding a round: while its letters' fills are being worked out, or while
    // a resize settles, nothing is planned and nothing advances. Only the
    // start() call that owns the current token lets go, so a later call simply
    // supersedes an earlier wait. The attribute hides the name tags (CSS).
    const hold = (token) => { state.waiting = token; host.dataset.waiting = 'true'; };
    const release = () => { state.waiting = 0; delete host.dataset.waiting; };
    const fail = () => { state.broken = true; host.dataset.error = 'true'; };
    host.dataset.waiting = 'true'; // no tags until the first round is planned
    delete host.dataset.error;

    // Which pictures have arrived: an attribute for tests and frame capture,
    // and the caption's links. A remount finds pictures already loaded.
    const publish = () => {
      const ready = pictures.filter(entry => pictureStatus(entry) === 'ready');
      host.dataset.pictures = ready.map(entry => entry.id).join(' ');
      setLinks(Object.fromEntries(ready.map(entry => [entry.id, pictureCache.get(entry.id).link])));
    };
    pictureWatchers.add(publish);
    if (pictures.some(entry => pictureCache.has(entry.id))) publish();

    const measure = (words, size) => {
      topCtx.font = `400 ${size}px ${FONT}`;
      return { width: topCtx.measureText(words).width, cap: topCtx.measureText('H').actualBoundingBoxAscent || size * 0.73 };
    };
    // Where a loaded picture and its line of type go on a stage that size (null: no room).
    const placed = (entry, width, height) => {
      const { scene } = pictureCache.get(entry.id);
      return pictureKit.pictureLayout({ width, height, aspect: scene.w / scene.h, words: entry.words, measure, park: oneRow(tagWidths, width) ? 0 : PARK_STRIP });
    };

    const stroke = (ctx, from, to, color, width) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(from[0], from[1]);
      ctx.lineTo(to[0], to[1]);
      ctx.stroke();
    };

    const paintBase = () => {
      const { view } = state;
      const scale = Math.min(2, window.devicePixelRatio || 1);
      for (const [canvas, ctx] of [[fill, fillCtx], [top, topCtx]]) {
        canvas.width = Math.round(view.width * scale);
        canvas.height = Math.round(view.height * scale);
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }
      // White letter interiors double as the mask: marker strokes use
      // source-atop, so color only ever lands inside the letters.
      fillCtx.globalCompositeOperation = 'source-over';
      fillCtx.fillStyle = '#fffdf6';
      // A picture's sheet of paper is a mask too (and gets the print shadow from CSS).
      const { picture } = view;
      if (picture) fillCtx.fillRect(picture.box.x, picture.box.y, picture.box.w, picture.box.h);
      topCtx.strokeStyle = INK;
      for (const row of view.rows) {
        fillCtx.font = topCtx.font = `400 ${row.size}px ${FONT}`;
        fillCtx.fillText(row.text, row.x, row.baseline);
        topCtx.lineWidth = Math.max(2.5, row.size * 0.028);
        topCtx.strokeText(row.text, row.x, row.baseline);
      }
      fillCtx.globalCompositeOperation = 'source-atop';
      if (picture) {
        const { box, art } = picture;
        topCtx.lineWidth = Math.max(1.5, box.w * 0.006);
        topCtx.strokeRect(box.x, box.y, box.w, box.h); // keyline
        // A coloring page's printed lines, frame and mark stay on top of the colour.
        if (art) { topCtx.imageSmoothingQuality = 'high'; topCtx.drawImage(art, box.x, box.y, box.w, box.h); }
      }
      for (const mark of state.strokes) {
        for (let i = 1; i < mark.points.length; i += 1) {
          stroke(topCtx, mark.points[i - 1].map(v => v * view.width), mark.points[i].map(v => v * view.width), mark.color, mark.width * view.width);
        }
      }
    };

    // Name tags follow the markers. A label that would run past the right edge
    // is held at the edge and slides under its pointer instead, so the words
    // "the bot" are never clipped and no label ever jumps from side to side.
    const placeTags = () => {
      const { width, height } = state.view;
      state.bots.forEach((bot, index) => {
        const tag = tags.current[index];
        if (!tag) return;
        // A curved hop may swing a little past the stage; the tag stays on it,
        // and never hangs lower than a parked one, over the caption.
        const x = Math.min(width, Math.max(0, bot.at[0]));
        const y = Math.min(height - 8, bot.at[1]);
        tag.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        const held = Math.min(0, width - tagWidths[index] - x).toFixed(1);
        if (tag.held !== held) tag.lastChild.style.transform = `translateX(${tag.held = held}px)`;
        // A painter with nothing to do stands at its parking spot, where its
        // label hangs over the caption: the tag is put away (CSS) until the
        // painter sets off again. Waiting there, or finished.
        const segment = bot.segments[bot.index];
        const idle = !segment || (segment.from === bot.park && segment.to === bot.park);
        if (tag.idle !== idle) tag.toggleAttribute('data-idle', tag.idle = idle);
      });
    };

    // Spends `budget` px of marker travel per painter. The budget is taken in
    // small steps, every painter in turn, and never across a barrier, so the
    // order in which paint lands is the same live and in a fast-forward.
    const advance = (budget) => {
      let left = budget;
      let busy = true;
      while (left > 0 && busy) {
        let step = Math.min(left, QUANTUM);
        const barrier = state.barriers.find(time => time > state.clock + 1e-6);
        if (barrier !== undefined) step = Math.min(step, barrier - state.clock);
        busy = false;
        for (const bot of state.bots) {
          let room = step;
          while (room > 0 && bot.index < bot.segments.length) {
            const segment = bot.segments[bot.index];
            const take = Math.min(room, segment.cost - bot.used);
            const t = (bot.used + take) / segment.cost;
            const next = segment.ctrl
              ? curvePoint(segment.from, segment.ctrl, segment.to, t)
              : [segment.from[0] + (segment.to[0] - segment.from[0]) * t, segment.from[1] + (segment.to[1] - segment.from[1]) * t];
            if (segment.draw) stroke(segment.layer === 'fill' ? fillCtx : segment.layer === 'top' ? topCtx : state.x.ctx, bot.at, next, segment.color, segment.width);
            bot.at = next;
            bot.used += take;
            room -= take;
            if (bot.used >= segment.cost - 1e-6) {
              bot.index += 1;
              bot.used = 0;
              if (bot.index < bot.segments.length) bot.at = bot.segments[bot.index].from;
            }
          }
          if (bot.index < bot.segments.length) busy = true;
        }
        state.clock += step;
        left -= step;
      }
      placeTags();
      // The painting is finished: every painter has left the poster (its tag is put away, see placeTags).
      if (!busy) host.dataset.parked = 'true';
      const phase = String(state.barriers.filter(time => time <= state.clock + 1e-6).length);
      if (host.dataset.phase !== phase) host.dataset.phase = phase;
      return busy;
    };

    // The second half of starting a round: once the letters' fills are known,
    // hand the work out and let the painters go. Until then the round is held.
    const proceed = (token) => {
      if (state.disposed || state.broken || state.token !== token) return;
      try {
        const { view } = state;
        // The poster face arrived while we waited: lay the round out again in it.
        if (view.face !== fontReady()) { start(state.forward); return; }
        if (!glyphsCached(view.glyphs)) {
          if (warmedFor !== token) {
            warmedFor = token;
            hold(token);
            warmGlyphs(charsOf(view.glyphs)).then(() => proceed(token));
            return;
          }
          // Still missing after a full pass: those letters get the fallback, so the round always starts.
          for (const glyph of view.glyphs) {
            const key = glyphKey(glyph.char);
            if (!glyphCache.has(key)) glyphCache.set(key, null);
          }
        }
        release();
        const planned = view.picture ? pictureJobs(view, state.seed, tagWidths, state.unit) : headlineJobs(view, state.seed, tagWidths, state.x);
        state.bots = planned.bots;
        state.barriers = planned.barriers;
        state.rate = planned.rate;
        placeTags();
        if (state.calm) { advance(Infinity); state.elapsed = 0; return; }
        if (state.forward > 0 && !advance(state.forward * state.rate)) state.doneAt = performance.now();
      } catch {
        stumble();
      }
    };

    // The first half: size the stage and paint the base (letters, the
    // visitor's own strokes). settle: called by the ResizeObserver; the base is
    // repainted at once and the bots' strokes are replayed only when the width
    // has stopped changing.
    const begun = (fastForward, settle) => {
      const width = host.clientWidth;
      if (!width) return;
      window.clearTimeout(state.settle);
      state.token += 1;
      const { token } = state;
      state.forward = fastForward;
      tagWidths = BOTS.map((_, index) => tags.current[index]?.offsetWidth || 110); // one layout read per start, never per frame
      delete host.dataset.parked;
      // The page's own headline sets the poster's height; later lines are
      // fitted inside it so nothing below the poster ever jumps.
      const base = layout(topCtx, headlines[0], width);
      const round = state.calm ? FIRST : state.round;
      let view = base;
      if (round.kind === 'picture') {
        // No room after a resize: the page headline for the rest of this round.
        const fit = placed(round.entry, width, base.height);
        if (fit) {
          const { scene, art } = pictureCache.get(round.entry.id);
          view = {
            ...fit, glyphs: glyphsFor(topCtx, fit.rows), width, mean: fit.rows.reduce((sum, row) => sum + row.size, 0) / fit.rows.length,
            face: fontReady(), picture: { box: fit.box, scene, art, entry: round.entry },
          };
        }
      } else if (round.index) {
        view = layout(topCtx, headlines[round.index], width);
        if (view.height > base.height) view = layout(topCtx, headlines[round.index], width, base.height / view.height);
      }
      view.height = base.height;
      host.style.height = base.height + 'px';
      state.view = view;
      state.unit = base.mean;
      host.dataset.round = view.picture ? round.entry.id : 'headline';
      setShown(host.dataset.round);
      paintBase();
      state.bots = [];
      state.barriers = [];
      state.clock = 0;
      state.doneAt = 0;
      host.dataset.phase = '0';
      if (settle) {
        hold(token);
        state.settle = window.setTimeout(() => proceed(token), SETTLE_MS);
        return;
      }
      proceed(token);
    };

    // Safety net: whatever goes wrong in here ends in a still poster, never in
    // a broken page. Nothing is logged; data-error marks the stage for tests.
    function start(fastForward = 0, settle = false) {
      if (state.broken) return;
      try { begun(fastForward, settle); } catch { stumble(); }
    }
    // A picture round that cannot be started: that picture is dropped for this
    // page view and the round shows the page headline. Anything else (or a
    // second failure) stops the poster where it is.
    function stumble() {
      const { round } = state;
      if (round.kind !== 'picture') { fail(); return; }
      pictureCache.set(round.entry.id, { status: 'failed', tries: 2 });
      state.round = FIRST;
      publish();
      start();
    }

    // Fetches the first picture, from the one whose turn is next, that has not
    // been asked for yet or has failed only once (its one retry). If that
    // fails, the next such picture is fetched at once, passing over the one
    // that just failed (`failed`), so a broken picture does not delay the one
    // after it. One such second attempt per round.
    const loadNext = (failed) => {
      for (let i = 0; i < pictures.length; i += 1) {
        const entry = pictures[(state.cursor + i) % pictures.length];
        const known = pictureCache.get(entry.id);
        if (entry === failed || (known && (known.status !== 'failed' || known.tries > 1))) continue;
        loadPicture(entry).then(() => { if (!failed && !state.disposed && pictureStatus(entry) === 'failed') loadNext(entry); });
        return;
      }
    };
    // A few seconds into a round, get the next one ready so it starts without
    // a wait: the letters of the next headline and of the pictures' lines, and
    // (during a headline) the next picture. This runs only while the poster is
    // being watched, so nothing is fetched for a hidden or paused poster.
    const prepare = () => {
      warmGlyphs(charsOfLines([...headlines[Math.ceil((state.n + 1) / 2) % headlines.length], ...pictures.map(entry => entry.words)]));
      if (state.round.kind === 'headline') loadNext(null);
    };

    const tick = (now) => {
      state.raf = 0;
      if (state.disposed || state.broken) return;
      try {
        motionChanged();
        if (state.calm) return; // a still poster asks for no frames
        const delta = Math.min(50, now - (state.last || now));
        state.last = now;
        if (state.view && state.visible && !document.hidden && !pausedRef.current && !state.waiting) {
          if (state.doneAt) {
            if (now - state.doneAt > HOLD_MS && !state.fading) {
              host.dataset.fading = 'true';
              state.fading = window.setTimeout(() => {
                state.fading = 0;
                state.n += 1;
                let pick = null;
                if (state.n % 2) { // odd rounds are picture slots
                  try {
                    pick = nextPicture(pictures, state.cursor, pictureStatus);
                    // Stage too small right now: skip the slot, the picture keeps its turn.
                    if (pick && !placed(pick.entry, state.view.width, state.view.height)) pick = null;
                  } catch {
                    pick = null;
                  }
                  if (pick) state.cursor = pick.cursor; else state.n += 1; // nothing to show: straight to the next headline
                }
                // Pinned for the whole round, so a resize replays the same content.
                state.round = pick ? { kind: 'picture', entry: pick.entry } : { kind: 'headline', index: (state.n / 2) % headlines.length };
                state.seed = 7 + state.n;
                state.elapsed = 0;
                state.prepared = false;
                start();
                delete host.dataset.fading;
              }, 520);
            }
          } else {
            state.elapsed += delta / 1000;
            const busy = advance((delta / 1000) * state.rate);
            if (!busy) state.doneAt = now;
            if (state.elapsed >= 1) joinX();
            if (!state.prepared && (state.elapsed >= PREPARE_AFTER_S || !busy)) {
              state.prepared = true;
              prepare();
            }
          }
        }
      } catch {
        fail(); // the poster keeps whatever is painted and stops asking for frames
        return;
      }
      if (!state.raf) state.raf = window.requestAnimationFrame(tick);
    };

    // Has the visitor's "reduce motion" setting changed? Asked on every frame
    // and on every resize as well as when the browser says so: Chromium sends
    // no change event for a query whose answer the page read first, and a
    // painting poster would stay frozen half painted. When it has: the still
    // headline, or the round from its beginning.
    function motionChanged() {
      if ((preview || motion.matches) === state.calm) return;
      state.calm = !state.calm;
      state.elapsed = 0;
      begin();
    }

    const begin = () => {
      if (state.disposed) return;
      // The observer's first callback can arrive after this; it is not a resize.
      lastWidth = host.clientWidth;
      start(state.elapsed);
      if (state.calm) joinX();
      setStill(state.calm);
      if (!state.raf && !state.calm && !state.broken) state.raf = window.requestAnimationFrame(tick);
    };

    // Wait for the poster face so the first frame is not drawn in a fallback.
    const fonts = document.fonts?.load ? document.fonts.load(`400 100px Anton`).catch(() => {}) : Promise.resolve();
    Promise.race([fonts, new Promise(resolve => window.setTimeout(resolve, 1800))]).then(begin);

    const resize = new ResizeObserver(() => {
      motionChanged();
      const width = host.clientWidth;
      if (!state.view || Math.abs(width - lastWidth) < 1) { lastWidth = width; return; }
      lastWidth = width;
      start(state.waiting ? state.forward : (state.doneAt ? Infinity : state.elapsed), true);
    });
    resize.observe(host);
    // Two changes can arrive in one call (off screen and back within a frame):
    // only the latest says where the poster is now.
    const watcher = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => { state.visible = entries[entries.length - 1].isIntersecting; }) : null;
    watcher?.observe(host);
    motion.addEventListener('change', motionChanged);

    // The visitor's own marker. Vertical swipes still scroll the page on touch.
    let mark = null;
    const point = event => {
      const box = top.getBoundingClientRect();
      return [event.clientX - box.left, event.clientY - box.top];
    };
    const down = (event) => {
      if (preview || (event.pointerType === 'mouse' && event.button !== 0) || !state.view) return;
      const at = point(event);
      mark = { color: inkRef.current, width: Math.max(5, state.view.mean * 0.045) / state.view.width, points: [at.map(v => v / state.view.width)], at };
      state.strokes.push(mark);
      if (state.strokes.length > 400) state.strokes.shift();
      stroke(topCtx, at, [at[0] + 0.1, at[1]], mark.color, mark.width * state.view.width);
      try { top.setPointerCapture(event.pointerId); } catch { /* capture is optional */ }
      setJoined(true);
    };
    const move = (event) => {
      if (!mark || !state.view) return;
      const at = point(event);
      stroke(topCtx, mark.at, at, mark.color, mark.width * state.view.width);
      mark.at = at;
      if (mark.points.length < 600) mark.points.push(at.map(v => v / state.view.width));
    };
    const up = () => { mark = null; };
    top.addEventListener('pointerdown', down);
    top.addEventListener('pointermove', move);
    top.addEventListener('pointerup', up);
    top.addEventListener('pointercancel', up);

    return () => {
      state.disposed = true;
      pictureWatchers.delete(publish);
      window.cancelAnimationFrame(state.raf);
      window.clearTimeout(state.fading);
      window.clearTimeout(state.settle);
      delete host.dataset.fading;
      resize.disconnect();
      watcher?.disconnect();
      motion.removeEventListener('change', motionChanged);
      top.removeEventListener('pointerdown', down);
      top.removeEventListener('pointermove', move);
      top.removeEventListener('pointerup', up);
      top.removeEventListener('pointercancel', up);
    };
  }, [text, preview]);

  // Every caption this page can ever show is rendered, one of them visible, so
  // the caption box has its final height from the first render and nothing
  // below it moves when the round changes, the visitor joins or a link arrives.
  const pictures = preview ? NO_PICTURES : pagePictures();
  const sheets = pictures.filter(entry => entry.sheetId);
  const current = pictures.find(entry => entry.id === shown);
  const linked = current?.sheetId && links[current.id] ? current.id : '';
  const active = joined
    ? (linked ? 'joined-' + linked : 'joined')
    : (current ? (current.sheetId ? (linked ? 'link-' + linked : 'sheet') : current.id) : 'headline');
  const names = <strong>{BOTS.map(bot => bot.name).join(', ').replace(/, ([^,]*)$/, ' & $1')}</strong>;
  const caption = (key, content) => <p key={key} aria-hidden={key === active ? undefined : 'true'}>{content}</p>;
  // Opens that sheet on a private canvas. A plain click stays in the app.
  const sheetLink = entry => <a className="jam-caption-link" href={'/draw?sheet=' + entry.sheetId} onClick={(event) => {
    if (!onNavigate || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    onNavigate('/draw?sheet=' + entry.sheetId);
  }}>Color this {entry.noun} yourself <span aria-hidden="true">↗</span></a>;

  return <figure className="jam-poster" data-no-ink="" data-still={still ? 'true' : undefined}>
    {/* data-waiting hides the name tags until the first round is planned; from then on the effect owns the attribute. */}
    <div className="jam-poster-stage" ref={frame} data-waiting="true">
      <canvas className="jam-poster-fill" ref={fillCanvas} aria-hidden="true" />
      <canvas className="jam-poster-top" ref={topCanvas} aria-hidden="true" />
      {!still && BOTS.map((bot, index) => <span className="jam-tag" key={bot.id} aria-hidden="true"
        ref={node => { tags.current[index] = node; }} style={{ '--tag': bot.tag }}>
        <svg width="18" height="20" viewBox="0 0 18 20"><path d="M2 1.5 16 10l-6.6 1.4L6 18Z" fill="var(--tag)" stroke="#181916" strokeWidth="1.6" strokeLinejoin="round" /></svg>
        <b>{bot.name}<small> the bot</small></b>
      </span>)}
    </div>
    <figcaption className="jam-poster-caption">
      <div className="jam-captions">
        {caption('headline', <>{names} are demo bots painting this poster. Grab a marker and draw on it.</>)}
        {pictures.filter(entry => !entry.sheetId).map(entry => caption(entry.id, <>{names} are demo bots {entry.caption}. Grab a marker and join in.</>))}
        {sheets.map(entry => caption('link-' + entry.id, <>{names} are demo bots {entry.caption}. {sheetLink(entry)}</>))}
        {sheets.length > 0 && caption('sheet', <>{names} are demo bots {sheets[0].caption}. Grab a marker and join in.</>)}
        {caption('joined', <><strong>You’re in.</strong> The other markers are demo bots. In a real room, your friends hold them.</>)}
        {sheets.map(entry => caption('joined-' + entry.id, <><strong>You’re in.</strong> The other markers are demo bots. {sheetLink(entry)}</>))}
      </div>
      {!preview && <div className="jam-poster-tools">
        <div className="jam-inks" role="group" aria-label="Your marker color">
          {VISITOR_INKS.map(option => <button type="button" key={option.value} className="jam-ink" style={{ '--chip': option.value }}
            aria-label={option.name + ' marker'} aria-pressed={ink === option.value} title={option.name + ' marker'} onClick={() => setInk(option.value)} />)}
        </div>
        {!still && <button type="button" className="jam-pause" onClick={() => setPaused(value => !value)}
          aria-label={paused ? 'Resume the coloring demo' : 'Pause the coloring demo'} title={paused ? 'Resume' : 'Pause'}>
          <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true" fill="currentColor">
            {paused ? <path d="m5 2.6 10 6.4-10 6.4z" /> : <path d="M4 3h3.5v12H4zm6.5 0H14v12h-3.5z" />}
          </svg>
        </button>}
      </div>}
    </figcaption>
  </figure>;
}
