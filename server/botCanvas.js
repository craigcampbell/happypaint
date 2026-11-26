// The paint bots' map of the page: which parts already hold paint.
//
// A bot may only ever paint on empty space. The server never draws pixels, so
// this module keeps a coarse grid over the 4000 x 2500 page and marks every
// cell that any stored op can have put paint on, on any client. Everything
// here is geometry: no canvas, no timers, no room state.
//
// THE GRID ONLY EVER FILLS UP. That one rule is what makes "never over
// existing paint" easy to hold:
//   - painting marks cells PAINT, whatever they held;
//   - MESS and a job's reserved slot are only written onto FREE cells;
//   - nothing turns a cell back to FREE except releasing a job's own unused
//     reservation, or throwing the whole grid away when the room's history is
//     replaced (a clear, a wipe, a moderation removal);
//   - erasers never free cells. A brush stroke lands on a client's layer when
//     its last op arrives, while an eraser cuts as it goes, so op order alone
//     cannot say whether paint survived an eraser.
//
// The marking is deliberately generous: a cell counts as painted when its
// square is anywhere near the widest thing any renderer could draw for the op.

import { performance } from 'node:perf_hooks';
import { isGameBotId } from '../src/utils/botIdentity.js';
import { normalizeSymmetry, transformPointsBySymmetry, transformSymmetryPoint } from '../src/utils/symmetry.js';

export const CELL = 25;
export const GRID_W = 160;
export const GRID_H = 100;
export const PAGE_W = CELL * GRID_W; // 4000, the shared canvas (src/utils/layers.js)
export const PAGE_H = CELL * GRID_H; // 2500

export const FREE = 0;
export const PAINT = 1;
export const MESS = 2;
export const FIRST_SLOT = 3; // 3..255: cells reserved by a running bot job

const HALF_DIAGONAL = CELL * Math.SQRT1_2; // centre of a cell to its corner
const MAX_OPEN_STROKES = 256;
const MAX_COORDINATE = 1e7; // beyond this the op is treated as unreadable
const MAX_TEXT_CHARS = 2000;
const TEXT_TALL_EM = 3; // text that is not plain: this much above and below its lines ...
const TEXT_MARK_EM = 0.5; // ... and this much more for each mark stacked on one letter

// ---- How far a stroke can put paint -----------------------------------------
//
// Ported from the client's renderer (src/utils/brushes.js), which the server
// cannot import. test/bot-canvas.test.mjs pins every number below to the real
// renderer, so widening a brush there without widening it here fails a test.

// brushSprites.js: a sprite cell is SPRITE_PX wide for a SPRITE_UNIT radius.
const SPRITE_EXTENT = 128 / 2 / 54;
const HALO_RADIUS = 2.4;
const BLOOM_RADIUS = 1.3;
const TILT_WIDEN = 0.4;
const DIFFUSE_SWELL = 0.55;
const POOL_WIDEN = 0.12;
const POOL_SHIFT = 0.15;
const SPLAY_NEUTRAL = 0.45;
const DAB_MIN_STEP = 1.5; // world px between dabs, at least
const FLICK_STEP_BOOST = 16; // one very long segment spaces its dabs up to 16 times wider
const FLICK_SEGMENT_PX = 900; // 600 dabs at the smallest step: where that boost can begin

const INLINE_SHAPES = new Set([
  'round', 'pencil', 'crayon', 'ellipse', 'glow', 'bristle', 'water', 'gouache', 'stamp',
  'wash', 'graphite', 'wax', 'softOval', 'matte', 'loaded', 'halo',
]);
const PLAIN_SPRITE_SHAPES = new Set(['wash', 'graphite', 'wax', 'softOval', 'matte']);
// Reach of the frozen per-dab shapes, in dab radii (the renderer's ink bounds).
const SHAPE_INK_REACH = { round: 1, water: 1, ellipse: 1.6, gouache: 1.3, pencil: 1.9, crayon: 1.9, glow: 4 };

// The shape of each catalog (v2) dab, which a v2 stroke looks up by brush id
// (brushCatalog in src/utils/brushes.js; only the fields that decide reach).
// A v2 stroke with any other brush id is given the widest of these.
const CATALOG_DABS = {
  marker: { shape: 'round' },
  crayon: { shape: 'crayon', scatter: 0.08 },
  pencil: { shape: 'pencil', scatter: 0.05 },
  paint: { shape: 'ellipse' },
  oil: { shape: 'bristle', bristles: 8, stretch: 2.2 },
  acrylic: { shape: 'bristle', bristles: 5, stretch: 1.7 },
  watercolor: { shape: 'water' },
  gouache: { shape: 'gouache' },
  ink: { shape: 'round' },
  glow: { shape: 'glow' },
};
export const CATALOG_DAB_IDS = Object.freeze(Object.keys(CATALOG_DABS));

// The legacy segment renderer (strokes without a dab, and any stroke a client
// draws while it already has four strokes open), per brush: half the widest
// line plus fleck throw (crayon), dot scatter (spray) or blur (glow), as a
// multiple of the jittered size.
const SEGMENT_REACH = { glow: 1.87, crayon: 1.05, spray: 0.72, paint: 0.67, pencil: 0.54, eraser: 0.6 };
const SEGMENT_REACH_DEFAULT = 0.67;

// Added to every radius: anti-aliasing, the bleed fringe a watercolor commit
// adds (up to 7 px) and the renderer's own 2 px ink margin.
const RADIUS_MARGIN = 12;
// A radius this large covers the page from anywhere on it.
const PAGE_REACH = 5000;

function isObject(value) {
  return value !== null && typeof value === 'object';
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

// normalizeInlineDab's own reading of a number: anything Number() makes finite.
function clampNumber(value, fallback, min, max) {
  const number = Number(value);
  return clamp(Number.isFinite(number) ? number : fallback, min, max);
}

// The fields of an inline dab that decide how far it reaches, with the same
// clamps normalizeInlineDab applies (src/utils/brushes.js).
function dabGeometry(dab) {
  const source = isObject(dab) ? dab : {};
  return {
    shape: INLINE_SHAPES.has(source.shape) ? source.shape : 'round',
    spacing: clampNumber(source.spacing, 0.14, 0.04, 0.5),
    scatter: clampNumber(source.scatter, 0, 0, 2),
    bristles: Math.round(clampNumber(source.bristles, 6, 1, 24)),
    stretch: clampNumber(source.stretch, 1, 0.3, 4),
    loaded: clampNumber(source.loaded, 0, 0, 1),
    bristleMemory: clampNumber(source.bristleMemory, 0, 0, 0.95),
    laneWobble: clampNumber(source.laneWobble, 0, 0, 0.5),
    aspect: clampNumber(source.aspect, 1, 0.3, 2),
    aspectJitter: clampNumber(source.aspectJitter, 0, 0, 0.5),
    sizeJitter: clampNumber(source.sizeJitter, 0, 0, 0.5),
    bloom: clampNumber(source.bloom, 0, 0, 0.6),
    tilt: clampNumber(source.tilt, 0, 0, 1),
    splay: clampNumber(source.splay, 0, 0, 1),
    diffuse: clampNumber(source.diffuse, 0, 0, 1),
    pool: clampNumber(source.pool, 0, 0, 1),
    roundness: clampNumber(source.roundness, 1, 0.1, 2),
  };
}

// dabExtent (src/utils/brushes.js) on already-clamped fields.
function extentOf(d) {
  let extent;
  switch (d.shape) {
    case 'ellipse':
      extent = 1.6;
      break;
    case 'gouache':
      extent = 1.3;
      break;
    case 'bristle':
      extent = Math.max(1, d.stretch || 1);
      break;
    case 'pencil':
      extent = 1.9;
      break;
    case 'crayon':
      extent = 1.9;
      break;
    case 'glow':
      extent = 2.7;
      break;
    case 'stamp':
      extent = Math.max(1, d.roundness || 1) * 1.42;
      break;
    case 'wash':
    case 'graphite':
    case 'wax':
    case 'softOval':
    case 'matte':
      extent = SPRITE_EXTENT * Math.max(1, (d.aspect || 1) + (d.aspectJitter || 0)) * (1 + (d.sizeJitter || 0));
      if (d.shape === 'wash' && d.bloom > 0) {
        extent *= BLOOM_RADIUS;
      }
      break;
    case 'loaded':
      extent = SPRITE_EXTENT * Math.max(1, d.stretch || 1);
      break;
    case 'halo':
      extent = HALO_RADIUS;
      break;
    default:
      extent = 1;
  }
  if (d.tilt > 0) {
    extent *= 1 + TILT_WIDEN * d.tilt;
  }
  if (d.diffuse > 0) {
    extent *= 1 + DIFFUSE_SWELL * d.diffuse;
  }
  if (d.pool > 0) {
    extent *= 1 + POOL_WIDEN * d.pool;
  }
  return extent + 2 * (d.scatter || 0);
}

/**
 * The client's dabExtent(normalizeInlineDab(dab)): the widest reach of one
 * dab ACROSS, as a multiple of the brush size. Half of it is a radius.
 */
export function dabExtentOf(dab) {
  return extentOf(dabGeometry(dab));
}

// How far from the stroke's path one dab can put a pixel, as a multiple of
// the brush size. This follows the renderer's own ink bounds
// (makeStrokeRenderer's inkAdd calls), which for some shapes reach further
// than dabExtent: the glow blur, bristle ribbons, a pooled wash's shifted
// centre, a bloom set off by damp paper.
function inkReachOf(d) {
  // The centre is thrown sideways by up to scatter x size.
  let shift = d.scatter;
  let radius = 0.5;
  let reach;
  const ribbonLanes = 0.85 + d.laneWobble + d.stretch + 2.04 / d.bristles;
  if (PLAIN_SPRITE_SHAPES.has(d.shape)) {
    radius *= (1 + d.sizeJitter) * (1 + TILT_WIDEN * d.tilt);
    let bloom = 1;
    if (d.shape === 'wash') {
      radius *= (1 + POOL_WIDEN * d.pool) * (1 + DIFFUSE_SWELL * d.diffuse);
      shift += POOL_SHIFT * d.pool;
      if (d.bloom > 0 || d.diffuse > 0) {
        bloom = BLOOM_RADIUS;
      }
    }
    reach = radius * Math.max(d.aspect + d.aspectJitter, 1) * SPRITE_EXTENT * bloom;
  } else if (d.shape === 'halo') {
    reach = radius * HALO_RADIUS * SPRITE_EXTENT;
  } else if (d.shape === 'loaded') {
    radius *= 1 + TILT_WIDEN * d.tilt;
    const ribbon = ribbonLanes + 0.85 * (1 - SPLAY_NEUTRAL) * d.splay;
    reach = radius * Math.max(ribbon, Math.max(d.stretch, 1) * SPRITE_EXTENT);
  } else if (d.shape === 'bristle') {
    reach = radius * ribbonLanes;
  } else if (d.shape === 'stamp') {
    reach = radius * Math.hypot(d.roundness, 1);
  } else {
    reach = radius * (Object.hasOwn(SHAPE_INK_REACH, d.shape) ? SHAPE_INK_REACH[d.shape] : 1);
  }
  return reach + shift;
}

// World px a dab can reach from the stroke's path at this brush size.
function dabReachPx(dab, size, flick) {
  const d = dabGeometry(dab);
  let reach = Math.max(extentOf(d) / 2, inkReachOf(d)) * size;
  // Bristle memory: each ribbon is drawn from where the bristle has been (a
  // trailing average of its past positions) to where it is now, so it can cut
  // a corner. The average trails by memory / (1 - memory) dab steps.
  const ribbons = d.shape === 'loaded' || (d.shape === 'bristle' && d.loaded > 0);
  if (ribbons && d.bristleMemory > 0) {
    const step = Math.max(DAB_MIN_STEP, d.spacing * (size > 80 ? 1.5 : 1) * size) * (flick ? FLICK_STEP_BOOST : 1);
    const trail = (d.bristleMemory / (1 - d.bristleMemory)) * step;
    const tilt = d.shape === 'loaded' ? 1 + TILT_WIDEN * d.tilt : 1;
    const lanes = 0.85 * (1 + (1 - SPLAY_NEUTRAL) * d.splay) + d.laneWobble + 2.04 / d.bristles;
    reach = Math.max(reach, (0.5 * tilt * lanes + d.scatter) * size + trail);
  }
  return reach;
}

// The widest catalog dab, as a multiple of the brush size (glow: a disc plus its blur).
const CATALOG_REACH_MAX = Math.max(...CATALOG_DAB_IDS.map((id) => dabReachPx(CATALOG_DABS[id], 1, false)));

function strokeReach(settings, flick) {
  const s = isObject(settings) ? settings : {};
  // The legacy segment renderer has no default size and no clamp on
  // variation: a missing or non-numeric value leaves the canvas line width
  // wherever an earlier stroke put it, so assume the widest line.
  const rawSize = Number(s.size);
  const rawVariation = Number(s.variation);
  const base = Number.isFinite(rawSize) && Number.isFinite(rawVariation)
    ? clamp(Math.abs(rawSize) * (1 + Math.abs(rawVariation)), 1, 160)
    : 160;
  if (s.brush === 'eraser') {
    // The eraser always takes the direct segment path, whatever else the op says.
    return Math.min(PAGE_REACH, SEGMENT_REACH.eraser * base + RADIUS_MARGIN);
  }
  const segmentK = typeof s.brush === 'string' && Object.hasOwn(SEGMENT_REACH, s.brush)
    ? SEGMENT_REACH[s.brush]
    : SEGMENT_REACH_DEFAULT;
  const segmentR = segmentK * base;
  // The dab renderer's own reading of the size (makeStrokeRenderer).
  const size = clamp(Number(s.size) || 24, 1, 160);
  const version = Number(s.v);
  let dabR = 0;
  if (version >= 3 && isObject(s.dab)) {
    dabR = dabReachPx(s.dab, size, flick);
  } else if (version >= 2) {
    dabR = typeof s.brush === 'string' && Object.hasOwn(CATALOG_DABS, s.brush)
      ? dabReachPx(CATALOG_DABS[s.brush], size, flick)
      : CATALOG_REACH_MAX * size;
  }
  const smearR = s.brush === 'smudge' || s.brush === 'goo' ? 1.5 * size : 0;
  const reach = Math.max(segmentR, dabR, smearR) + RADIUS_MARGIN;
  return Number.isFinite(reach) ? Math.min(PAGE_REACH, reach) : PAGE_REACH;
}

/**
 * How far from a point of this stroke any client can put a pixel, in world
 * px. It covers the dab renderer, the legacy segment renderer (the same op is
 * drawn by either, depending on how many strokes a client has open) and the
 * smear brushes. For the eraser it is how far the eraser cuts.
 */
export function paintRadius(settings) {
  return strokeReach(settings, false);
}

// The widest any inline dab can reach without bristle memory: every field of
// a wash at its limit, at the largest size.
export const MAX_PAINT_RADIUS = paintRadius({
  brush: 'watercolor',
  size: 160,
  variation: 0,
  v: 3,
  dab: { shape: 'wash', scatter: 2, aspect: 2, aspectJitter: 0.5, sizeJitter: 0.5, bloom: 0.6, tilt: 1, diffuse: 1, pool: 1 },
});

// ---- The grid ---------------------------------------------------------------

/**
 * `cells` holds FREE, PAINT, MESS or a job's slot per 25 px cell. `blind`
 * means an op could not be read: treat the whole page as taken. `open`
 * remembers each unfinished stroke's settings and last point, so a later op
 * of the same stroke is marked with the right radius and joined to it.
 */
export function createGrid() {
  return { cells: new Uint8Array(GRID_W * GRID_H), blind: false, open: new Map(), building: false };
}

// PAINT lands on anything. MESS and a job's slot only ever take FREE cells.
function put(cells, index, value) {
  if (value === PAINT) {
    cells[index] = PAINT;
  } else if (cells[index] === FREE) {
    cells[index] = value;
  }
}

// Mark every cell whose square can touch the rectangle grown by `r`.
function markAround(cells, x0, y0, x1, y1, r, value) {
  const cx0 = Math.max(0, Math.floor((x0 - r) / CELL));
  const cx1 = Math.min(GRID_W - 1, Math.floor((x1 + r) / CELL));
  const cy0 = Math.max(0, Math.floor((y0 - r) / CELL));
  const cy1 = Math.min(GRID_H - 1, Math.floor((y1 + r) / CELL));
  if (cx0 > cx1 || cy0 > cy1) {
    return;
  }
  const reach = r + HALF_DIAGONAL;
  const reach2 = reach * reach;
  for (let cy = cy0; cy <= cy1; cy += 1) {
    const py = (cy + 0.5) * CELL;
    const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
    const dy2 = dy * dy;
    if (dy2 > reach2) {
      continue;
    }
    const row = cy * GRID_W;
    for (let cx = cx0; cx <= cx1; cx += 1) {
      const px = (cx + 0.5) * CELL;
      const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
      if (dx * dx + dy2 <= reach2) {
        put(cells, row + cx, value);
      }
    }
  }
}

// Mark every cell whose square can touch the segment a-b grown by `r`.
function markCapsule(cells, ax, ay, bx, by, r, value) {
  const cx0 = Math.max(0, Math.floor((Math.min(ax, bx) - r) / CELL));
  const cx1 = Math.min(GRID_W - 1, Math.floor((Math.max(ax, bx) + r) / CELL));
  const cy0 = Math.max(0, Math.floor((Math.min(ay, by) - r) / CELL));
  const cy1 = Math.min(GRID_H - 1, Math.floor((Math.max(ay, by) + r) / CELL));
  if (cx0 > cx1 || cy0 > cy1) {
    return;
  }
  const reach = r + HALF_DIAGONAL;
  const reach2 = reach * reach;
  const ux = bx - ax;
  const uy = by - ay;
  const length2 = ux * ux + uy * uy;
  for (let cy = cy0; cy <= cy1; cy += 1) {
    const py = (cy + 0.5) * CELL;
    const row = cy * GRID_W;
    for (let cx = cx0; cx <= cx1; cx += 1) {
      const px = (cx + 0.5) * CELL;
      let t = length2 > 0 ? ((px - ax) * ux + (py - ay) * uy) / length2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = px - (ax + ux * t);
      const dy = py - (ay + uy * t);
      if (dx * dx + dy * dy <= reach2) {
        put(cells, row + cx, value);
      }
    }
  }
}

// Mark a polyline grown by `r`. Runs of close points are marked together as
// one box, which costs far less than a disc per point and only ever marks
// more. A long segment is marked exactly; `flickRadius` (when given) is used
// for a segment long enough to space its dabs out.
function markPath(cells, points, r, value, flickRadius = null) {
  const count = points.length;
  if (count === 0) {
    return;
  }
  const limit = Math.max(CELL / 2, r / 4);
  let x0 = points[0].x;
  let y0 = points[0].y;
  let x1 = x0;
  let y1 = y0;
  for (let i = 1; i < count; i += 1) {
    const p = points[i];
    const q = points[i - 1];
    const spanX = Math.abs(p.x - q.x);
    const spanY = Math.abs(p.y - q.y);
    if (spanX > limit || spanY > limit) {
      markAround(cells, x0, y0, x1, y1, r, value);
      const flick = flickRadius && Math.hypot(spanX, spanY) > FLICK_SEGMENT_PX;
      markCapsule(cells, q.x, q.y, p.x, p.y, flick ? flickRadius() : r, value);
      x0 = p.x;
      y0 = p.y;
      x1 = p.x;
      y1 = p.y;
      continue;
    }
    const nx0 = Math.min(x0, p.x);
    const ny0 = Math.min(y0, p.y);
    const nx1 = Math.max(x1, p.x);
    const ny1 = Math.max(y1, p.y);
    if (nx1 - nx0 > limit || ny1 - ny0 > limit) {
      markAround(cells, x0, y0, x1, y1, r, value);
      x0 = Math.min(q.x, p.x);
      y0 = Math.min(q.y, p.y);
      x1 = Math.max(q.x, p.x);
      y1 = Math.max(q.y, p.y);
    } else {
      x0 = nx0;
      y0 = ny0;
      x1 = nx1;
      y1 = ny1;
    }
  }
  markAround(cells, x0, y0, x1, y1, r, value);
}

/** Mark a path of world points grown by `r` world px. */
export function markPoints(grid, points, r, value = PAINT) {
  markPath(grid.cells, points, r, value);
}

/** Mark every cell a world rectangle { x, y, w, h } overlaps. */
export function markRect(grid, rect, value = PAINT) {
  if (!isObject(rect) || !finite(rect.x, rect.y, rect.w, rect.h)) {
    return;
  }
  const { cx0, cy0, cx1, cy1 } = cellRange(
    Math.min(rect.x, rect.x + rect.w), Math.min(rect.y, rect.y + rect.h),
    Math.max(rect.x, rect.x + rect.w), Math.max(rect.y, rect.y + rect.h),
  );
  for (let cy = cy0; cy <= cy1; cy += 1) {
    for (let cx = cx0; cx <= cx1; cx += 1) {
      put(grid.cells, cy * GRID_W + cx, value);
    }
  }
}

function finite(...values) {
  for (const value of values) {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > MAX_COORDINATE) {
      return false;
    }
  }
  return true;
}

const UNREADABLE = Symbol('unreadable');

// Text the box formula below is known to cover: 1.25 em for each UTF-16 unit
// and one em above and below the lines. Printable ASCII, Latin-1 and Latin
// Extended-A, Greek, the basic Cyrillic letters, everyday dashes and quotes,
// kana, CJK ideographs, Hangul syllables, full-width forms (exactly one em
// each) and the emoji of the supplementary planes (two units for one sign).
//
// Anything else is not: a three-em dash is three em in one unit, the Arabic
// ligature U+FDFD is wider still, and marks stacked on a letter climb far
// above the line. The server cannot measure a font it does not have, so for
// such a text the whole band of the page to the right of where it starts is
// marked, with more height (see boxOf).
const PLAIN_RANGES = [
  [0x0a, 0x0a], // the line break
  [0x20, 0x7e], // printable ASCII
  [0xa0, 0x17f], // Latin-1 and Latin Extended-A
  [0x384, 0x3ce], // Greek
  [0x400, 0x45f], // basic Cyrillic
  [0x200d, 0x200d], // the joiner inside an emoji (no width)
  [0x2010, 0x2027], // hyphens, dashes up to one em, quotes, bullets, the ellipsis
  [0x2032, 0x203a], // primes and angle quotes
  [0x20ac, 0x20ac], // the euro sign
  [0x3000, 0x3029], [0x3030, 0x3098], [0x309b, 0x30ff], // CJK punctuation and kana
  [0x4e00, 0x9fff], // CJK ideographs
  [0xac00, 0xd7a3], // Hangul syllables
  [0xfe0f, 0xfe0f], // the "draw as emoji" selector (no width)
  [0xff01, 0xff60], // full-width forms
  [0x1f1e6, 0x1f1ff], // flag letters
  [0x1f300, 0x1faff], // emoji
];

function isPlainText(text) {
  for (const char of text) {
    const code = char.codePointAt(0);
    let plain = false;
    for (const [from, to] of PLAIN_RANGES) {
      if (code >= from && code <= to) {
        plain = true;
        break;
      }
    }
    if (!plain) {
      return false;
    }
  }
  return true;
}
const TEXT_MARKS = /\p{M}+/gu;

// The longest run of combining marks in a text (marks stacked on one letter).
function longestMarkRun(text) {
  let longest = 0;
  for (const match of text.matchAll(TEXT_MARKS)) {
    longest = Math.max(longest, [...match[0]].length);
  }
  return longest;
}

// The box a shape, image, text or fill op can paint in, as [x0, y0, x1, y1];
// null when it paints nothing; UNREADABLE when its numbers cannot be trusted.
function boxOf(op) {
  if (op.kind === 'fill') {
    // A flood fill (src/utils/fill.js) carries the box its painter's fill
    // covered, and every client clips its flood to that box, so nothing a
    // fill paints is ever outside it. Without a readable box (no such op is
    // stored: the server refuses it) the whole page could hold its paint.
    const box = op.box;
    if (Array.isArray(box) && box.length === 4 && finite(box[0], box[1], box[2], box[3]) && box[2] > 0 && box[3] > 0) {
      return [box[0], box[1], box[0] + box[2], box[1] + box[3]];
    }
    return [0, 0, PAGE_W, PAGE_H];
  }
  if (op.kind === 'shape') {
    const { start, end } = op;
    const opts = isObject(op.opts) ? op.opts : {};
    // drawShape: lineWidth = max(1, size), default 8, no upper clamp.
    const width = Math.max(1, opts.size === undefined ? 8 : opts.size);
    if (!isObject(start) || !isObject(end) || !finite(start.x, start.y, end.x, end.y, width)) {
      return UNREADABLE;
    }
    const grow = width / 2 + 20;
    return [
      Math.min(start.x, end.x) - grow, Math.min(start.y, end.y) - grow,
      Math.max(start.x, end.x) + grow, Math.max(start.y, end.y) + grow,
    ];
  }
  if (op.kind === 'image') {
    if (!finite(op.x, op.y, op.w, op.h)) {
      return UNREADABLE;
    }
    // A negative width or height flips the picture.
    return [
      Math.min(op.x, op.x + op.w) - 20, Math.min(op.y, op.y + op.h) - 20,
      Math.max(op.x, op.x + op.w) + 20, Math.max(op.y, op.y + op.h) + 20,
    ];
  }
  if (op.kind === 'text') {
    const text = op.text == null ? '' : String(op.text);
    if (!text) {
      return null; // drawText draws nothing for an empty text
    }
    const opts = isObject(op.opts) ? op.opts : {};
    // drawText: font size = max(8, fontSize), default 64, no upper clamp.
    const fontSize = Math.max(8, opts.fontSize === undefined ? 64 : opts.fontSize);
    if (text.length > MAX_TEXT_CHARS || !isObject(op.point) || !finite(op.point.x, op.point.y, fontSize)) {
      return UNREADABLE;
    }
    const lines = text.split('\n');
    let longest = 0;
    for (const line of lines) {
      longest = Math.max(longest, line.length);
    }
    if (opts.fontFamily === undefined && isPlainText(text)) {
      return [
        op.point.x - fontSize, op.point.y - fontSize,
        op.point.x + fontSize * (1.25 * longest + 2), op.point.y + fontSize * (1.2 * lines.length + 1),
      ];
    }
    // Signs whose width or height cannot be known here, or a font of the
    // sender's choosing (drawText takes opts.fontFamily; the studio's own
    // Text tool never sends one). The lines are drawn left to right from the
    // point, so everything to the right of it is taken, to the edge of the
    // page; three em above and below, and half an em more for every mark
    // stacked on a letter (measured in a browser: a mark adds about a fifth
    // of an em; test/bot-canvas-text.integration.mjs).
    const tall = TEXT_TALL_EM + TEXT_MARK_EM * longestMarkRun(text);
    return [
      op.point.x - 2 * fontSize, op.point.y - fontSize * tall,
      Math.max(PAGE_W, op.point.x + fontSize * (1.25 * longest + 2)), op.point.y + fontSize * (1.2 * lines.length + tall),
    ];
  }
  return UNREADABLE;
}

// Every box an op can paint in: boxOf's box, and for a shape made in a
// symmetry room (opts.symmetry, src/utils/shapes.js drawShapeSymmetric) the
// box of each copy too. A radial copy is turned, so the copy's box is the box
// around all four turned corners. Null / UNREADABLE as boxOf.
function boxesOf(op) {
  const box = boxOf(op);
  if (!box || box === UNREADABLE) {
    return box;
  }
  const symmetry = op.kind === 'shape' && isObject(op.opts) && op.opts.symmetry ? normalizeSymmetry(op.opts.symmetry) : null;
  if (!symmetry || symmetry.copies < 2) {
    return [box];
  }
  const corners = [
    { x: box[0], y: box[1] }, { x: box[2], y: box[1] },
    { x: box[2], y: box[3] }, { x: box[0], y: box[3] },
  ];
  const boxes = [box];
  for (let i = 1; i < symmetry.copies; i += 1) {
    const turned = corners.map((corner) => transformSymmetryPoint(corner, symmetry, i, PAGE_W, PAGE_H));
    boxes.push([
      Math.min(...turned.map((p) => p.x)), Math.min(...turned.map((p) => p.y)),
      Math.max(...turned.map((p) => p.x)), Math.max(...turned.map((p) => p.y)),
    ]);
  }
  return boxes;
}

function strokeKey(op) {
  return `${op.userId}:${op.strokeId}`;
}

// A draw op's points, checked. Null when they cannot be trusted.
function pointsOf(op) {
  if (!Array.isArray(op.points)) {
    return null;
  }
  for (const point of op.points) {
    if (!isObject(point) || !finite(point.x, point.y)) {
      return null;
    }
  }
  return op.points;
}

// Every path a draw op paints along: the op's own points, joined to the
// stroke's last point (clients draw that join too), once per symmetry copy.
function pathsOf(points, settings, from) {
  const path = from ? [from, ...points] : points;
  if (path.length === 0) {
    return [];
  }
  const symmetry = isObject(settings) && settings.symmetry ? normalizeSymmetry(settings.symmetry) : null;
  if (symmetry && symmetry.copies > 1) {
    return transformPointsBySymmetry(path, symmetry, PAGE_W, PAGE_H);
  }
  return [path];
}

const WHOLE_PAGE = Object.freeze({ x0: 0, y0: 0, x1: PAGE_W, y1: PAGE_H });

/**
 * The box in which this op can change pixels on any client (for an eraser:
 * where it cuts), grown by the slack the grid marks with, as
 * { x0, y0, x1, y1 } in world px. Null when the op changes nothing. An op
 * that cannot be read answers with the whole page.
 *
 * `settings` are the stroke's settings when the op carries none; `from` is
 * the stroke's previous point, when it has one.
 */
export function opBounds(op, settings = null, from = null) {
  if (!isObject(op)) {
    return WHOLE_PAGE;
  }
  if (op.kind !== 'draw') {
    const boxes = boxesOf(op);
    if (boxes === UNREADABLE) {
      return WHOLE_PAGE;
    }
    if (!boxes) {
      return null;
    }
    return {
      x0: Math.min(...boxes.map((b) => b[0])), y0: Math.min(...boxes.map((b) => b[1])),
      x1: Math.max(...boxes.map((b) => b[2])), y1: Math.max(...boxes.map((b) => b[3])),
    };
  }
  const points = pointsOf(op);
  const used = isObject(op.settings) ? op.settings : settings;
  if (!points || !isObject(used)) {
    return WHOLE_PAGE;
  }
  const paths = pathsOf(points, used, from);
  if (paths.length === 0) {
    return null;
  }
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const path of paths) {
    for (const point of path) {
      x0 = Math.min(x0, point.x);
      y0 = Math.min(y0, point.y);
      x1 = Math.max(x1, point.x);
      y1 = Math.max(y1, point.y);
    }
  }
  const r = paintRadius(used);
  const grow = r + Math.max(CELL / 2, r / 4) + CELL;
  return { x0: x0 - grow, y0: y0 - grow, x1: x1 + grow, y1: y1 + grow };
}

/**
 * opBounds one box per copy: a stroke or shape made in a symmetry room paints
 * one copy per mirror or turn, and each copy gets its own box here (opBounds
 * is the box around all of them). Same slack and same answers otherwise: an
 * array of { x0, y0, x1, y1 }, null when the op changes nothing, the whole
 * page for an op that cannot be read.
 */
export function opCopyBoxes(op, settings = null, from = null) {
  if (!isObject(op)) {
    return [WHOLE_PAGE];
  }
  if (op.kind !== 'draw') {
    const boxes = boxesOf(op);
    if (boxes === UNREADABLE) {
      return [WHOLE_PAGE];
    }
    return boxes ? boxes.map((b) => ({ x0: b[0], y0: b[1], x1: b[2], y1: b[3] })) : null;
  }
  const points = pointsOf(op);
  const used = isObject(op.settings) ? op.settings : settings;
  if (!points || !isObject(used)) {
    return [WHOLE_PAGE];
  }
  const paths = pathsOf(points, used, from);
  if (paths.length === 0) {
    return null;
  }
  const r = paintRadius(used);
  const grow = r + Math.max(CELL / 2, r / 4) + CELL;
  return paths.map((path) => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const point of path) {
      x0 = Math.min(x0, point.x);
      y0 = Math.min(y0, point.y);
      x1 = Math.max(x1, point.x);
      y1 = Math.max(y1, point.y);
    }
    return { x0: x0 - grow, y0: y0 - grow, x1: x1 + grow, y1: y1 + grow };
  });
}

/** opBounds for an op about to be folded: its stroke's settings and last point come from the grid. */
export function opBoundsIn(grid, op) {
  const known = isObject(op) && op.kind === 'draw' ? grid.open.get(strokeKey(op)) : null;
  return opBounds(op, known ? known.settings : null, known ? known.last : null);
}

function rememberStroke(open, key, entry) {
  open.delete(key); // re-inserting keeps the map ordered by last use
  open.set(key, entry);
  if (open.size > MAX_OPEN_STROKES) {
    open.delete(open.keys().next().value);
  }
}

function foldDraw(grid, op, value) {
  const key = strokeKey(op);
  const known = grid.open.get(key) || null;
  const settings = isObject(op.settings) ? op.settings : known ? known.settings : null;
  const points = pointsOf(op);
  if (!points || !isObject(settings)) {
    // Unreadable points, or a continuation of a stroke whose settings were
    // never seen: its brush, size and symmetry are unknown, so nothing on the
    // page can be called empty.
    grid.blind = true;
    return;
  }
  if (settings.brush !== 'eraser') {
    const r = strokeReach(settings, false);
    const flickRadius = () => strokeReach(settings, true);
    for (const path of pathsOf(points, settings, known ? known.last : null)) {
      if (r >= 400) {
        // A reach this wide is a hostile or hand-made brush: mark its whole box.
        let x0 = Infinity;
        let y0 = Infinity;
        let x1 = -Infinity;
        let y1 = -Infinity;
        let longest = 0;
        for (let i = 0; i < path.length; i += 1) {
          const point = path[i];
          x0 = Math.min(x0, point.x);
          y0 = Math.min(y0, point.y);
          x1 = Math.max(x1, point.x);
          y1 = Math.max(y1, point.y);
          if (i > 0) {
            longest = Math.max(longest, Math.hypot(point.x - path[i - 1].x, point.y - path[i - 1].y));
          }
        }
        const reach = longest > FLICK_SEGMENT_PX ? flickRadius() : r;
        markAround(grid.cells, x0 - reach, y0 - reach, x1 + reach, y1 + reach, 0, value);
      } else {
        markPath(grid.cells, path, r, value, flickRadius);
      }
    }
  }
  if (op.end) {
    grid.open.delete(key);
    return;
  }
  const lastPoint = points.length > 0 ? points[points.length - 1] : null;
  rememberStroke(grid.open, key, {
    settings,
    last: lastPoint ? { x: lastPoint.x, y: lastPoint.y } : known ? known.last : null,
  });
}

function foldOp(grid, op, value) {
  if (!isObject(op)) {
    grid.blind = true;
    return;
  }
  if (op.kind === 'draw') {
    foldDraw(grid, op, value);
    return;
  }
  const boxes = boxesOf(op);
  if (boxes === UNREADABLE) {
    grid.blind = true;
  } else if (boxes) {
    for (const box of boxes) {
      markAround(grid.cells, box[0], box[1], box[2], box[3], 0, value);
    }
  }
}

/**
 * Fold one stored op into the grid.
 *
 * | Op                         | What is marked                                             |
 * | draw, any brush but eraser | the path grown by paintRadius, every symmetry copy, joined |
 * |                            | to the stroke's previous op                                |
 * | draw, eraser               | nothing (erasers never free cells)                         |
 * | shape, image, text         | its box (see boxOf); a shape's every symmetry copy too     |
 * | fill                       | its box (every client clips its flood to it)               |
 * | anything else, or numbers  | grid.blind = true: no free space until the history changes |
 * | that cannot be trusted     |                                                            |
 *
 * Ops of one stroke must be folded in the order they were stored. While a
 * grid is being built (advanceBuilder) this does nothing: the builder folds
 * the whole history, ops stored during the build included.
 */
export function markOp(grid, op, value = PAINT) {
  if (grid.building) {
    return;
  }
  foldOp(grid, op, value);
}

// ---- Reservations and tests a bot makes before it paints ---------------------

// The cells a world box overlaps (a box that only touches a cell's edge does not overlap it).
function cellRange(x0, y0, x1, y1) {
  const cx0 = Math.floor(x0 / CELL);
  const cy0 = Math.floor(y0 / CELL);
  return {
    cx0: Math.max(0, cx0),
    cy0: Math.max(0, cy0),
    cx1: Math.min(GRID_W - 1, Math.max(cx0, Math.ceil(x1 / CELL) - 1)),
    cy1: Math.min(GRID_H - 1, Math.max(cy0, Math.ceil(y1 / CELL) - 1)),
  };
}

/**
 * Reserve a world box { x, y, w, h } for a job: every FREE cell in it becomes
 * `slot`. Returns { reserved, blocked }: how many cells were taken, and how
 * many cells of the box were not free.
 */
export function reserveBox(grid, box, slot) {
  const { cx0, cy0, cx1, cy1 } = cellRange(box.x, box.y, box.x + box.w, box.y + box.h);
  let reserved = 0;
  let blocked = 0;
  for (let cy = cy0; cy <= cy1; cy += 1) {
    for (let cx = cx0; cx <= cx1; cx += 1) {
      const index = cy * GRID_W + cx;
      if (grid.cells[index] === FREE) {
        grid.cells[index] = slot;
        reserved += 1;
      } else if (grid.cells[index] !== slot) {
        blocked += 1;
      }
    }
  }
  return { reserved, blocked };
}

/** Every cell still holding `slot` becomes FREE again. Returns how many. */
export function releaseSlot(grid, slot) {
  const { cells } = grid;
  let released = 0;
  for (let index = 0; index < cells.length; index += 1) {
    if (cells[index] === slot) {
      cells[index] = FREE;
      released += 1;
    }
  }
  return released;
}

// Does every cell whose square the disc touches pass `accept`? `offPage` is
// the answer for a disc that reaches past the edge of the page.
function discCells(grid, x, y, r, accept, offPage) {
  if (grid.blind || !finite(x, y, r)) {
    return false;
  }
  if (x - r < 0 || y - r < 0 || x + r > PAGE_W || y + r > PAGE_H) {
    if (!offPage) {
      return false;
    }
  }
  const cx0 = Math.max(0, Math.floor((x - r) / CELL));
  const cx1 = Math.min(GRID_W - 1, Math.floor((x + r) / CELL));
  const cy0 = Math.max(0, Math.floor((y - r) / CELL));
  const cy1 = Math.min(GRID_H - 1, Math.floor((y + r) / CELL));
  const r2 = r * r;
  for (let cy = cy0; cy <= cy1; cy += 1) {
    const top = cy * CELL;
    const dy = y < top ? top - y : y > top + CELL ? y - top - CELL : 0;
    for (let cx = cx0; cx <= cx1; cx += 1) {
      const left = cx * CELL;
      const dx = x < left ? left - x : x > left + CELL ? x - left - CELL : 0;
      if (dx * dx + dy * dy <= r2 && !accept(grid.cells[cy * GRID_W + cx])) {
        return false;
      }
    }
  }
  return true;
}

/** True when every cell under the disc is the job's own `slot`, and the disc is on the page. */
export function discIsOwn(grid, x, y, r, slot) {
  return discCells(grid, x, y, r, (cell) => cell === slot, false);
}

/** For bot erasers: true when every cell under the disc is MESS or FREE. */
export function discIsMessOrFree(grid, x, y, r) {
  return discCells(grid, x, y, r, (cell) => cell === FREE || cell === MESS, true);
}

/**
 * Top-left cell indexes (cy * GRID_W + cx) of every cw x ch window of cells
 * that is completely FREE. `within` limits the search to a world rectangle
 * { x, y, w, h }. A blind grid has no free window.
 */
export function freeWindows(grid, cw, ch, within = null) {
  const out = [];
  if (grid.blind || !(cw >= 1) || !(ch >= 1)) {
    return out;
  }
  let minX = 0;
  let minY = 0;
  let maxX = GRID_W;
  let maxY = GRID_H;
  if (within) {
    minX = Math.max(0, Math.ceil(within.x / CELL));
    minY = Math.max(0, Math.ceil(within.y / CELL));
    maxX = Math.min(GRID_W, Math.floor((within.x + within.w) / CELL));
    maxY = Math.min(GRID_H, Math.floor((within.y + within.h) / CELL));
  }
  if (maxX - minX < cw || maxY - minY < ch) {
    return out;
  }
  // taken[y][x]: how many non-free cells lie above and to the left.
  const stride = GRID_W + 1;
  const taken = new Int32Array(stride * (GRID_H + 1));
  const { cells } = grid;
  for (let cy = 0; cy < GRID_H; cy += 1) {
    let run = 0;
    for (let cx = 0; cx < GRID_W; cx += 1) {
      if (cells[cy * GRID_W + cx] !== FREE) {
        run += 1;
      }
      taken[(cy + 1) * stride + cx + 1] = taken[cy * stride + cx + 1] + run;
    }
  }
  for (let cy = minY; cy + ch <= maxY; cy += 1) {
    for (let cx = minX; cx + cw <= maxX; cx += 1) {
      const sum = taken[(cy + ch) * stride + cx + cw] - taken[cy * stride + cx + cw]
        - taken[(cy + ch) * stride + cx] + taken[cy * stride + cx];
      if (sum === 0) {
        out.push(cy * GRID_W + cx);
      }
    }
  }
  return out;
}

// ---- Building a grid from a room's history, a few milliseconds at a time ------

/** State of one build. `lastOpId` is the id of the last op folded so far. */
export function createGridBuilder() {
  return { lastOpId: 0, done: false, next: 0, lastOp: null };
}

function opIndexById(history, opId) {
  let lo = 0;
  let hi = history.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const value = (history[mid] && history[mid].opId) || 0;
    if (value === opId) {
      return mid;
    }
    if (value < opId) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return -1;
}

// Where to carry on. A front trim between two slices shifts every index, so
// the last folded op is looked up again; if it is gone the build starts over
// (folding an op twice only ever marks more).
function resumeIndex(builder, grid, history) {
  if (!builder.lastOp) {
    return 0;
  }
  if (history[builder.next - 1] === builder.lastOp) {
    return builder.next;
  }
  if (typeof builder.lastOp.opId === 'number') {
    const index = opIndexById(history, builder.lastOp.opId);
    if (index >= 0 && history[index] === builder.lastOp) {
      return index + 1;
    }
  }
  grid.open.clear();
  return 0;
}

/**
 * Fold more of `history` into `grid`, for about `budgetMs` (it always makes
 * some progress). Returns true once the whole history has been folded. Ops by
 * a Messy Bots bot mark MESS, everything else PAINT; hidden ops count too
 * (they may be restored).
 *
 * The builder owns the grid until it is done: markOp does nothing meanwhile,
 * and ops stored during the build are folded when the builder reaches them.
 * After that, fold each newly stored op with markOp.
 */
export function advanceBuilder(builder, grid, history, budgetMs, now = () => performance.now()) {
  if (builder.done) {
    return true;
  }
  if (!grid.building) {
    // First slice: whatever was folded before the build had no history
    // behind it, so its stroke memory and its verdict are not kept.
    grid.building = true;
    grid.blind = false;
    grid.open.clear();
  }
  let index = resumeIndex(builder, grid, history);
  const deadline = now() + budgetMs;
  do {
    const stop = Math.min(history.length, index + 16);
    for (; index < stop; index += 1) {
      const op = history[index];
      foldOp(grid, op, isObject(op) && isGameBotId(op.userId) ? MESS : PAINT);
    }
  } while (index < history.length && now() < deadline);
  builder.next = index;
  builder.lastOp = index > 0 ? history[index - 1] : null;
  builder.lastOpId = (builder.lastOp && builder.lastOp.opId) || 0;
  if (index >= history.length) {
    builder.done = true;
    grid.building = false;
  }
  return builder.done;
}

// ---- Mess spots: what a Messy Bots round counts -------------------------------

const SPOT_BUCKET = 50;
const SPOT_BUCKETS_X = PAGE_W / SPOT_BUCKET;
const SPOT_BUCKETS_Y = PAGE_H / SPOT_BUCKET;

/**
 * Sample points along the mess, each rubbed out at most once.
 *   add(points, spacing, path)      sample a mess op's points; `path` is an
 *                                   object the caller keeps per scribble so
 *                                   the spacing carries from op to op
 *   eraseAlong(points, r, by, from) rub out every spot within r of the path;
 *                                   returns how many were newly rubbed out
 *   planAlong(points, r, limit)     how much of a path an eraser may trace
 *                                   before it has rubbed out more than
 *                                   `limit` spots; rubs nothing out
 *   leftIn(from, to)                spots not yet rubbed out in an index range
 *   total, left, cleanedBy          counts; cleanedBy is a Map of by -> count
 */
export function createSpots() {
  const xs = [];
  const ys = [];
  const cleaned = []; // false, or true once rubbed out
  const buckets = new Map(); // bucket index -> spot indexes
  const cleanedBy = new Map();
  let left = 0;

  const addSpot = (x, y) => {
    if (!(x >= 0 && x < PAGE_W && y >= 0 && y < PAGE_H)) {
      return;
    }
    const index = xs.length;
    xs.push(x);
    ys.push(y);
    cleaned.push(false);
    left += 1;
    const bucket = Math.floor(y / SPOT_BUCKET) * SPOT_BUCKETS_X + Math.floor(x / SPOT_BUCKET);
    const list = buckets.get(bucket);
    if (list) {
      list.push(index);
    } else {
      buckets.set(bucket, [index]);
    }
  };

  // Every spot within r of (x, y) that is still there: visit(index).
  const eachNear = (x, y, r, visit) => {
    const bx0 = Math.max(0, Math.floor((x - r) / SPOT_BUCKET));
    const bx1 = Math.min(SPOT_BUCKETS_X - 1, Math.floor((x + r) / SPOT_BUCKET));
    const by0 = Math.max(0, Math.floor((y - r) / SPOT_BUCKET));
    const by1 = Math.min(SPOT_BUCKETS_Y - 1, Math.floor((y + r) / SPOT_BUCKET));
    const r2 = r * r;
    for (let row = by0; row <= by1; row += 1) {
      for (let column = bx0; column <= bx1; column += 1) {
        const list = buckets.get(row * SPOT_BUCKETS_X + column);
        if (!list) {
          continue;
        }
        for (const index of list) {
          if (cleaned[index]) {
            continue;
          }
          const dx = xs[index] - x;
          const dy = ys[index] - y;
          if (dx * dx + dy * dy <= r2) {
            visit(index);
          }
        }
      }
    }
  };

  const eraseAt = (x, y, r, by) => {
    let count = 0;
    eachNear(x, y, r, (index) => {
      cleaned[index] = true;
      count += 1;
    });
    if (count > 0) {
      left -= count;
      cleanedBy.set(by, (cleanedBy.get(by) || 0) + count);
    }
    return count;
  };

  // The steps an eraser takes from `previous` to `point`, as eraseAlong walks them.
  const eachStep = (previous, point, r, visit) => {
    if (previous) {
      const length = Math.hypot(point.x - previous.x, point.y - previous.y);
      const steps = Math.min(4096, Math.ceil(length / Math.max(1, r / 2)));
      for (let i = 1; i < steps; i += 1) {
        const t = i / steps;
        visit(previous.x + (point.x - previous.x) * t, previous.y + (point.y - previous.y) * t);
      }
    }
    visit(point.x, point.y);
  };

  return {
    add(points, spacing = 30, path = null) {
      const state = path || {};
      const from = xs.length;
      for (const point of points || []) {
        if (!isObject(point) || !finite(point.x, point.y)) {
          continue;
        }
        if (state.x === undefined) {
          addSpot(point.x, point.y); // the first point of a scribble is a spot
          state.carry = 0;
        } else {
          let dx = point.x - state.x;
          let dy = point.y - state.y;
          let length = Math.hypot(dx, dy);
          let x = state.x;
          let y = state.y;
          while (state.carry + length >= spacing) {
            const step = spacing - state.carry;
            x += (dx / length) * step;
            y += (dy / length) * step;
            addSpot(x, y);
            dx = point.x - x;
            dy = point.y - y;
            length = Math.hypot(dx, dy);
            state.carry = 0;
          }
          state.carry += length;
        }
        state.x = point.x;
        state.y = point.y;
      }
      return { from, to: xs.length };
    },
    eraseAlong(points, r, by, from = null) {
      if (!(r > 0)) {
        return 0;
      }
      let count = 0;
      let previous = isObject(from) && finite(from.x, from.y) ? from : null;
      for (const point of points || []) {
        if (!isObject(point) || !finite(point.x, point.y)) {
          continue;
        }
        eachStep(previous, point, r, (x, y) => {
          count += eraseAt(x, y, r, by);
        });
        previous = point;
      }
      return count;
    },
    /**
     * Plan an eraser's trace of a path without rubbing anything out. Answers
     * { first, last, to, count }: the first `to` points of the path reach
     * `count` spots that are still there, never more than `limit`; `first` and
     * `last` are the first and the last of those points that reach one (-1
     * when none does). An eraser of radius r drawn along points[0..to) rubs
     * out at most `count` spots, whoever else is rubbing meanwhile.
     */
    planAlong(points, r, limit = Infinity) {
      const plan = { first: -1, last: -1, to: 0, count: 0 };
      if (!(r > 0) || !Array.isArray(points)) {
        return plan;
      }
      const seen = new Set();
      let previous = null;
      for (let i = 0; i < points.length; i += 1) {
        const point = points[i];
        if (!isObject(point) || !finite(point.x, point.y)) {
          break;
        }
        const added = [];
        eachStep(previous, point, r, (x, y) => {
          eachNear(x, y, r, (index) => {
            if (!seen.has(index)) {
              seen.add(index);
              added.push(index);
            }
          });
        });
        if (seen.size > limit) {
          for (const index of added) {
            seen.delete(index);
          }
          break;
        }
        if (added.length > 0) {
          if (plan.first < 0) {
            plan.first = i;
          }
          plan.last = i;
        }
        plan.to = i + 1;
        previous = point;
      }
      plan.count = seen.size;
      return plan;
    },
    leftIn(from, to) {
      let count = 0;
      for (let index = Math.max(0, from); index < to && index < cleaned.length; index += 1) {
        if (!cleaned[index]) {
          count += 1;
        }
      }
      return count;
    },
    get total() {
      return xs.length;
    },
    get left() {
      return left;
    },
    cleanedBy,
  };
}
