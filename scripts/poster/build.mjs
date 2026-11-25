// Generates the pictures the homepage demo bots paint between headlines
// (src/data/posterPictures.js). Run it by hand when a picture should change;
// its output is committed, and nothing here runs in the browser or the server.
//
//   node scripts/poster/build.mjs mona  [--ref scripts/poster/refs/mona-lisa-960.jpg]
//   node scripts/poster/build.mjs sheet snail|whale [--library <dir>]
//   node scripts/poster/build.mjs all   [--library <dir>]
//
//   --library <dir>  the coloring library (default: $COLORING_LIB or ./coloring-library).
//                    It is only read.
//   --out <dir>      write under this folder instead of the repository (same
//                    relative paths), to try something without touching the
//                    committed files.
//
// Writes
//   src/data/poster/monaLisa.js              a marker rendition of the Mona Lisa as a stroke plan
//   src/data/poster/snail.js, whale.js       colouring plans for two of our own coloring pages
//   public/media/poster/snail.webp, whale.webp   their line art, 540 x 700
// and prints what each bot paints, how much paper is covered, how often a pen
// goes down and how large the files are. It exits with status 1 when a plan is
// not valid (that plan is not written) or a budget is exceeded. One fixed seed
// per picture: a rerun on the same machine writes the same bytes.
//
// The Mona Lisa plan is derived from a photograph of the painting (public
// domain, see ASSET_CREDITS.md). Only stroke coordinates and colours leave this
// script; the photograph is never shipped. Every fill is made of loops that
// follow the shape (src/utils/posterStrokes.js); there is no scan fill.
//
// Look at the result with scripts/poster/render.mjs before committing it.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import sharp from 'sharp';

import { BOTS } from '../../src/data/bots.js';
import { POSTER_PICTURES } from '../../src/data/posterPictures.js';
import { decodePicture, validatePicturePlan } from '../../src/utils/posterPlan.js';
import {
  components,
  contourFill,
  distanceField,
  keepNeeded,
  layeredFill,
  pathLength,
  penDownRate,
  pictureTimeline,
  regionMask,
  resample,
  rgbToLab,
  scanTriples,
  seeded,
  shortStrokeShare,
  smooth,
  splitLong,
  stamp,
  thin,
  tracePaths,
} from './raster.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const KB = 1024;
const [PIP, FERN, MOMO, ZED] = [0, 1, 2, 3];

// What each source file is expected to be. A different file still works, but
// the output will differ from the committed one, so it is worth a warning.
const SOURCES = {
  mona: '5f223c31ba0a477eb7cbe5e5f959d822cbfc46081b19b96498cbd5601d9ac81d',
  snail: '157317f3f8314ac5e6b0bc3b60a009767bbde189fc431052030e60aae40bda5f',
  whale: '6415e72209c554654e4351b2df8ebbdab295400c5aa68d84faf77882f65d62c3',
};

// The limits the tests enforce as well (test/poster-plan.test.mjs).
const BUDGET = {
  monaGzip: 20 * KB,
  monaRaw: 64 * KB,
  sheetGzip: 8 * KB,
  image: 20 * KB,
  shortStrokes: 0.08, // share of strokes shorter than half their own width
  penDowns: 16, // per second, any painter in any phase, over the time it is busy
  botShare: 0.12, // Mona Lisa: every bot paints at least this share of the stroke length
};

// ---- command line -----------------------------------------------------------

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const OUT = resolve(option('--out', ROOT));
const LIBRARY = resolve(option('--library', process.env.COLORING_LIB || join(ROOT, 'coloring-library')));
const REFERENCE = resolve(option('--ref', join(ROOT, 'scripts/poster/refs/mona-lisa-960.jpg')));

const problems = [];
const say = (...parts) => console.log(...parts);
// One budget line of the report; an overrun fails the run at the end.
const within = (id, label, value, limit, show = value => String(value)) => {
  const fine = value <= limit;
  say(`  ${fine ? 'ok ' : 'OVER'} ${label}: ${show(value)} (limit ${show(limit)})`);
  if (!fine) problems.push(`${id}: ${label}: ${show(value)} is over ${show(limit)}`);
};
const bytes = value => `${value} B`;
const percent = value => `${(value * 100).toFixed(1)}%`;

// Reads a source file's hash. A missing file stops the run with a plain
// message; a different file only earns a warning.
function checkSource(file, expected, label, hint) {
  if (!existsSync(file)) throw new Error(`${label} was not found at ${file}\n  ${hint}`);
  const found = createHash('sha256').update(readFileSync(file)).digest('hex');
  if (found !== expected) say(`WARNING: ${label} is not the file this plan was designed on.\n  ${file}\n  sha256 ${found}\n  wanted ${expected}`);
}

function writeOut(relative, data) {
  const file = join(OUT, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, data);
  return file;
}

// ---- shared: ordering, encoding, the report ----------------------------------

const lastPoint = (job) => {
  const stroke = job.strokes[job.strokes.length - 1];
  return stroke.points[stroke.points.length - 1];
};
const span = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

// A greedy tour, so a cursor wanders instead of jumping: from `from`, always
// the job whose first point is nearest the pen. With `reversible`, a job that
// is a single stroke may be drawn from its far end when that end is nearer.
// Returns the ordered jobs and where the pen ends up.
function tour(jobs, from, reversible = false) {
  const left = jobs.slice();
  const ordered = [];
  let pen = from;
  while (left.length) {
    let best = 0;
    let bestDistance = Infinity;
    let flip = false;
    left.forEach((job, index) => {
      const near = span(pen, job.strokes[0].points[0]);
      if (near < bestDistance) { bestDistance = near; best = index; flip = false; }
      if (reversible && job.strokes.length === 1) {
        const far = span(pen, lastPoint(job));
        if (far < bestDistance) { bestDistance = far; best = index; flip = true; }
      }
    });
    const [job] = left.splice(best, 1);
    if (flip) job.strokes[0].points.reverse();
    ordered.push(job);
    pen = lastPoint(job);
  }
  return { ordered, pen };
}

// Fewer pen-downs: where one stroke of a job ends within `reach` of where the
// next begins, and allowed(end, start) says the line between them is on the
// job's own ground, the pen stays down and the two become one stroke.
function joinStrokes(strokes, reach, allowed = () => true) {
  const joined = [];
  for (const stroke of strokes) {
    const before = joined[joined.length - 1];
    const end = before && before.points[before.points.length - 1];
    if (before && before.width === stroke.width && span(end, stroke.points[0]) <= reach && allowed(end, stroke.points[0])) before.points.push(...stroke.points);
    else joined.push({ width: stroke.width, points: stroke.points.slice() });
  }
  return joined;
}

// Working pixels to plan units: the plan is stored at twice the working grid,
// in whole numbers.
const unitsOf = value => Math.round(value * 2);

// One stroke as [width, x0, y0, dx1, dy1, ...]. Points that land on the same
// plan unit as the one before are dropped; a stroke left with one point is a dab.
function encodeStroke({ width, points }) {
  const flat = [Math.max(1, unitsOf(width))];
  let lastX = 0;
  let lastY = 0;
  points.forEach(([x, y], index) => {
    const px = unitsOf(x);
    const py = unitsOf(y);
    if (index && px === lastX && py === lastY) return;
    flat.push(px - lastX, py - lastY);
    lastX = px;
    lastY = py;
  });
  return flat;
}

// bots[bot][phase] = [{ ink: '#rrggbb', strokes: [{ width, points }] }] in
// working pixels -> the plan object of src/data/poster/*.js. `palette` lists
// the colours in the order they should be stored; one that is never used is
// left out.
function encodePlan(id, width, height, bots, palette) {
  const used = new Set(bots.flat(2).map(job => job.ink));
  const inks = palette.filter(hex => used.has(hex));
  for (const hex of used) if (!inks.includes(hex)) throw new Error(`${id}: ${hex} is not in the palette`);
  const encoded = bots.map(phases => phases.map(jobs => jobs.map(job => [inks.indexOf(job.ink), ...job.strokes.map(encodeStroke)])));
  return { v: 1, id, w: unitsOf(width), h: unitsOf(height), inks, bots: encoded };
}

const moduleText = plan => [
  '// GENERATED by scripts/poster/build.mjs. Do not edit; rerun the script.',
  '// Stroke plan only: no photograph or third-party image data is in this file.',
  `export default ${JSON.stringify(plan)};`,
  '',
].join('\n');

// Checks one finished plan against the format and the budgets, and prints how
// its round will run. Returns null for a plan that is not valid (it is then
// not written), otherwise what the caller needs for its own checks.
function report(plan, text, gzipLimit, rawLimit) {
  const entry = POSTER_PICTURES.find(candidate => candidate.id === plan.id);
  const checked = validatePicturePlan(plan);
  if (!checked.ok) {
    problems.push(`${plan.id}: the plan is not valid (${checked.error}); nothing was written for it`);
    say(`\n${plan.id}: NOT VALID (${checked.error})`);
    return null;
  }
  const scene = decodePicture(plan);
  const timeline = pictureTimeline(scene, { finale: entry.finale });
  const perSecond = timeline.makespan / entry.seconds;
  const names = BOTS.map(bot => bot.name);

  let jobs = 0;
  let strokes = 0;
  let points = 0;
  let scans = 0;
  let overshoot = 0;
  const lengths = BOTS.map(() => scene.phases.map(() => 0));
  scene.phases.forEach((perBot, phase) => perBot.forEach((list, bot) => list.forEach((job) => {
    jobs += 1;
    for (const stroke of job.strokes) {
      strokes += 1;
      points += stroke.points.length;
      scans += scanTriples(stroke.points, stroke.width);
      lengths[bot][phase] += pathLength(stroke.points);
      for (const [x, y] of stroke.points) {
        overshoot = Math.max(overshoot, stroke.width / 2 - x, x + stroke.width / 2 - scene.w, stroke.width / 2 - y, y + stroke.width / 2 - scene.h);
      }
    }
  })));
  const total = lengths.flat().reduce((sum, value) => sum + value, 0);

  say(`\n${plan.id}: ${jobs} jobs, ${strokes} strokes, ${points} points, ${plan.inks.length} inks`);
  let before = 0;
  timeline.barriers.forEach((barrier, phase) => {
    const seconds = (barrier - before) / perSecond;
    before = barrier;
    const rows = names.map((name, bot) => {
      const { cost, strokes: downs } = timeline.busy[bot][phase];
      const busy = cost / perSecond;
      return `${name} ${Math.round(lengths[bot][phase] / 2)} px, ${downs} strokes${downs ? `, busy ${busy.toFixed(1)} s (${(downs / Math.max(1, busy)).toFixed(1)}/s)` : ''}`;
    });
    say(`  phase ${phase}: ${seconds.toFixed(1)} s of ${entry.seconds} s\n    ${rows.join('\n    ')}`);
  });
  say(`  share of the stroke length: ${names.map((name, bot) => `${name} ${percent(lengths[bot].reduce((sum, value) => sum + value, 0) / total)}`).join(', ')}`);
  say(`  furthest past the paper, half the marker included: ${percent(Math.max(0, overshoot) / scene.w)} of the width (limit 3.0%, checked by the plan validation)`);

  within(plan.id, 'module gzip', gzipSync(text, { level: 9 }).length, gzipLimit, bytes);
  if (rawLimit) within(plan.id, 'module raw', Buffer.byteLength(text), rawLimit, bytes);
  within(plan.id, 'strokes shorter than half their width', shortStrokeShare(scene), BUDGET.shortStrokes, percent);
  within(plan.id, 'pen-downs per second (busiest painter and phase)', penDownRate(timeline, entry.seconds), BUDGET.penDowns, value => value.toFixed(1));
  within(plan.id, 'scan-fill triples', scans, 0);
  return { scene, lengths, total };
}

// ---- coloring sheets ----------------------------------------------------------

// Which region is painted by which bot, in which of its two inks
// (src/data/bots.js). `at` is any point inside the region, in pixels of the
// 540 x 700 line art. Regions that are not listed stay paper: the page
// background and the sky are never coloured, and no two touching regions share
// an ink.
const SHEETS = {
  snail: {
    sheetId: 'rainbow-shell-snail-coloring-page',
    seed: 39595,
    thicken: 0,
    paint: [
      { at: [142, 474], bot: FERN, ink: 1, what: 'body' },
      { at: [333, 374], bot: FERN, ink: 0, what: 'shell centre' },
      { at: [255, 459], bot: FERN, ink: 0, what: 'small lower wedge' },
      { at: [280, 234], bot: PIP, ink: 0, what: 'wedge with the heart (upper left)' },
      { at: [327, 305], bot: PIP, ink: 1, what: 'wedge with the star (top)' },
      { at: [280, 403], bot: PIP, ink: 0, what: 'inner wedge' },
      { at: [409, 415], bot: PIP, ink: 0, what: 'heart (lower right)' },
      { at: [332, 450], bot: PIP, ink: 1, what: 'sun' },
      { at: [372, 335], bot: MOMO, ink: 0, what: 'wedge with the star (right)' },
      { at: [455, 391], bot: MOMO, ink: 1, what: 'wedge with the heart (right)' },
      { at: [256, 285], bot: MOMO, ink: 1, what: 'heart (upper left)' },
      { at: [380, 474], bot: ZED, ink: 1, what: 'wedge with the sun' },
      { at: [240, 349], bot: ZED, ink: 0, what: 'left wedge' },
      { at: [348, 257], bot: ZED, ink: 1, what: 'star (top)' },
      { at: [418, 318], bot: ZED, ink: 0, what: 'star (right)' },
      { at: [63, 396], bot: ZED, ink: 0, what: 'cheek (left)' },
      { at: [179, 399], bot: ZED, ink: 0, what: 'cheek (right)' },
    ],
  },
  whale: {
    sheetId: 'happy-whale-splashing-water-coloring-page',
    seed: 39595,
    // The whale's lines are about 6 px wide in the 1080 px sheet (the snail's
    // are 10), which is 2 px on a phone. They are made a little heavier in the
    // homepage copy; the library sheet itself is untouched.
    thicken: 1.6,
    paint: [
      { at: [218, 643], bot: MOMO, ink: 0, what: 'sea' },
      { at: [73, 528], bot: MOMO, ink: 1, what: 'sea band (left)' },
      { at: [486, 531], bot: MOMO, ink: 1, what: 'sea band (right)' },
      { at: [194, 265], bot: MOMO, ink: 1, what: 'drop (left)' },
      { at: [314, 259], bot: MOMO, ink: 1, what: 'drop (right)' },
      { at: [315, 447], bot: FERN, ink: 0, what: 'whale' },
      { at: [220, 528], bot: FERN, ink: 1, what: 'belly stripe' },
      { at: [186, 523], bot: FERN, ink: 1, what: 'belly stripe' },
      { at: [269, 536], bot: FERN, ink: 1, what: 'belly stripe' },
      { at: [156, 512], bot: FERN, ink: 1, what: 'belly stripe' },
      { at: [359, 542], bot: FERN, ink: 1, what: 'belly stripe' },
      { at: [131, 495], bot: FERN, ink: 1, what: 'belly stripe' },
      { at: [362, 553], bot: FERN, ink: 1, what: 'belly stripe' },
      { at: [416, 112], bot: ZED, ink: 0, what: 'cloud (top right)' },
      { at: [79, 317], bot: ZED, ink: 0, what: 'cloud (left)' },
      { at: [441, 255], bot: ZED, ink: 1, what: 'cloud (right)' },
      { at: [124, 121], bot: PIP, ink: 1, what: 'sun' },
      { at: [297, 189], bot: PIP, ink: 0, what: 'spout heart' },
      { at: [212, 469], bot: PIP, ink: 0, what: 'tongue' },
    ],
  },
};
const ART = { w: 540, h: 700 };
const SHEET_BLEED = 1.5; // px the colour runs under the printed line, so no white halo shows
const LINE_ALPHA = 100; // a pixel of the line art this opaque is a printed line
const TOO_THIN = 2.2; // a region whose widest part is thinner than this is not painted

// The line art: the sheet's alpha channel (the sheets are black with the
// drawing in alpha), optionally thickened, at 540 x 700.
async function sheetArt(file, thicken) {
  const source = sharp(file);
  const { width, height } = await source.metadata();
  let alpha = await source.extractChannel(3).raw().toBuffer();
  if (thicken > 0) {
    // Grey dilation: every pixel takes the darkest line value within a disc.
    const reach = Math.ceil(thicken);
    const heavy = Buffer.from(alpha);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        let best = alpha[y * width + x];
        if (best === 255) continue;
        for (let dy = -reach; dy <= reach; dy += 1) {
          const row = y + dy;
          if (row < 0 || row >= height) continue;
          for (let dx = -reach; dx <= reach; dx += 1) {
            const column = x + dx;
            if (column < 0 || column >= width || dx * dx + dy * dy > thicken * thicken) continue;
            const value = alpha[row * width + column];
            if (value > best) best = value;
          }
        }
        heavy[y * width + x] = best;
      }
    }
    alpha = heavy;
  }
  // A one-channel raw buffer comes back with three channels after a resize
  // unless it is told to stay grey.
  const small = await sharp(alpha, { raw: { width, height, channels: 1 } })
    .resize(ART.w, ART.h, { kernel: 'lanczos3', fit: 'fill' }).toColourspace('b-w').raw().toBuffer();
  const rgba = Buffer.alloc(ART.w * ART.h * 4);
  for (let i = 0; i < ART.w * ART.h; i += 1) rgba[i * 4 + 3] = small[i];
  const webp = await sharp(rgba, { raw: { width: ART.w, height: ART.h, channels: 4 } })
    .webp({ quality: 50, alphaQuality: 60, effort: 6 }).toBuffer();
  return { alpha: small, webp, source: { width, height } };
}

// The paintable regions of the line art: everything the lines enclose, inside
// the printed frame.
function sheetRegions(alpha) {
  const { w, h } = ART;
  const line = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) line[i] = alpha[i] >= LINE_ALPHA ? 1 : 0;
  const rowInk = (y) => { let n = 0; for (let x = 0; x < w; x += 1) n += line[y * w + x]; return n / w; };
  const columnInk = (x) => { let n = 0; for (let y = 0; y < h; y += 1) n += line[y * w + x]; return n / h; };
  // The frame is the outermost rows and columns that are mostly line.
  let top = 0;
  while (top < h && rowInk(top) < 0.6) top += 1;
  let bottom = h - 1;
  while (bottom > 0 && rowInk(bottom) < 0.6) bottom -= 1;
  let left = 0;
  while (left < w && columnInk(left) < 0.6) left += 1;
  let right = w - 1;
  while (right > 0 && columnInk(right) < 0.6) right -= 1;
  if (!(top < bottom && left < right)) throw new Error('no printed frame found in the line art');
  // Seal it: the bottom rule has gaps beside the drawesome.art mark, and the
  // page background would leak into the margin through them.
  for (let x = left; x <= right; x += 1) { line[top * w + x] = 1; line[bottom * w + x] = 1; }
  for (let y = top; y <= bottom; y += 1) { line[y * w + left] = 1; line[y * w + right] = 1; }
  const { labels, regions } = components(line, w, h, value => value === 1);
  const inside = regions.filter(region => region.x0 > left && region.x1 < right && region.y0 > top && region.y1 < bottom);
  return { labels, regions: inside, frame: { top, bottom, left, right } };
}

const sheetBrush = widest => (widest >= 30 ? 20 : Math.max(6, Math.min(14, 0.9 * widest)));

async function buildSheet(name) {
  const sheet = SHEETS[name];
  const file = join(LIBRARY, 'full', `${sheet.sheetId}.png`);
  checkSource(file, SOURCES[name], `the ${name} sheet`, 'Pass --library <dir> or set COLORING_LIB to the coloring library (the folder that holds full/).');
  const rand = seeded(sheet.seed);
  const { alpha, webp, source } = await sheetArt(file, sheet.thicken);
  if (source.width !== ART.w * 2 || source.height !== ART.h * 2) throw new Error(`${name}: the sheet is ${source.width} x ${source.height}, expected ${ART.w * 2} x ${ART.h * 2}`);
  const { labels, regions, frame } = sheetRegions(alpha);
  const byLabel = new Map(regions.map(region => [region.id + 1, region]));
  const taken = new Set();
  const perBot = BOTS.map(() => []);
  const rows = [];

  for (const entry of sheet.paint) {
    const region = byLabel.get(labels[entry.at[1] * ART.w + entry.at[0]]);
    if (!region) throw new Error(`${name}: no region at ${entry.at} (${entry.what})`);
    if (taken.has(region)) throw new Error(`${name}: the region at ${entry.at} (${entry.what}) is listed twice`);
    taken.add(region);
    const crop = regionMask(labels, ART.w, region, 2);
    const dist = distanceField(crop.mask, crop.w, crop.h);
    if (dist.max < TOO_THIN) {
      rows.push(`${entry.what}: too thin to paint, left as paper`);
      continue;
    }
    const brush = sheetBrush(dist.max);
    const brushes = [brush, Math.max(4, 0.55 * brush)];
    const strokes = [];
    for (const patch of splitLong(crop.mask, crop.w, crop.h, { brush, rand })) {
      const filled = layeredFill(patch, crop.w, crop.h, brushes, {
        bleed: SHEET_BLEED, spacing: 0.4, rand, touch: { bridge: 3, minLength: 1 },
        dist: patch === crop.mask ? dist : undefined,
      });
      strokes.push(...filled.strokes);
    }
    if (!strokes.length) throw new Error(`${name}: nothing was drawn for ${entry.what}`);
    // How much of the region is still paper once every stroke is down.
    const covered = new Uint8Array(crop.w * crop.h);
    for (const stroke of strokes) stamp(covered, crop.w, crop.h, stroke.points, stroke.width, 1);
    let area = 0;
    let bare = 0;
    for (let i = 0; i < crop.mask.length; i += 1) {
      if (!crop.mask[i]) continue;
      area += 1;
      if (!covered[i]) bare += 1;
    }
    perBot[entry.bot].push({
      ink: BOTS[entry.bot].inks[entry.ink],
      strokes: strokes.map(stroke => ({ width: stroke.width, points: stroke.points.map(([x, y]) => [x + crop.ox, y + crop.oy]) })),
    });
    rows.push(`${entry.what}: ${BOTS[entry.bot].name}, markers ${brushes.map(value => value.toFixed(1)).join(' + ')} px, ${strokes.length} strokes, ${percent(bare / area)} left bare`);
  }

  // One phase. Each bot walks its regions as a tour from where it enters.
  const bots = perBot.map((jobs, bot) => [tour(jobs, [ART.w * (0.15 + 0.23 * bot), -40]).ordered]);
  const plan = encodePlan(name, ART.w, ART.h, bots, BOTS.flatMap(bot => bot.inks));
  const text = moduleText(plan);
  if (!report(plan, text, BUDGET.sheetGzip)) return;
  within(name, 'line art', webp.length, BUDGET.image, bytes);
  say(`  frame rows ${frame.top} and ${frame.bottom}, columns ${frame.left} and ${frame.right}; ${regions.length} regions inside it, ${taken.size} painted`);
  for (const row of rows) say(`    ${row}`);
  say(`  wrote ${writeOut(`src/data/poster/${name}.js`, text)}`);
  say(`  wrote ${writeOut(`public/media/poster/${name}.webp`, webp)}`);
}

// ---- Mona Lisa ----------------------------------------------------------------

const GRID = { w: 336, h: 500 }; // the working grid; plan units are twice this
const MONA_SEED = 20261123;

// Every ink belongs to one bot: its two own inks (src/data/bots.js) and a few
// lighter and darker ones of the same family. The result is a pop-art
// rendition in the bots' colours, not the painting's browns.
const MONA_INKS = {
  P0: { bot: PIP, hex: '#ffdc9c' }, // skin, light
  P4: { bot: PIP, hex: '#ffbb5c' }, // skin, shade
  P1: { bot: PIP, hex: BOTS[PIP].inks[1] }, // Pip's orange: sleeves, warm lights
  P2: { bot: PIP, hex: BOTS[PIP].inks[0] }, // Pip's vermilion: sleeve shadow, earth
  P3: { bot: PIP, hex: '#a93a22' }, // dark sienna: hair edge by the face
  F0: { bot: FERN, hex: BOTS[FERN].inks[1] }, // Fern's lime: near landscape lights
  F1: { bot: FERN, hex: BOTS[FERN].inks[0] }, // Fern's green: dress lights, landscape
  F2: { bot: FERN, hex: '#16865a' }, // deep green: dress
  F3: { bot: FERN, hex: '#0d5540' }, // darkest green: dress folds
  M0: { bot: MOMO, hex: '#bfecf3' }, // pale sky
  M1: { bot: MOMO, hex: BOTS[MOMO].inks[1] }, // Momo's cyan: haze, water
  M2: { bot: MOMO, hex: BOTS[MOMO].inks[0] }, // Momo's blue: far mountains
  Z0: { bot: ZED, hex: BOTS[ZED].inks[1] }, // Zed's purple: hair lights
  Z1: { bot: ZED, hex: '#5b34c0' }, // deep purple: hair and veil
  Z2: { bot: ZED, hex: '#2d1668' }, // dark violet: deepest shadows and every detail line
  Z3: { bot: ZED, hex: BOTS[ZED].inks[0] }, // Zed's pink: the lips
};
const INK_KEYS = Object.keys(MONA_INKS);
const INK = Object.fromEntries(INK_KEYS.map((key, index) => [key, index]));
const inkBot = index => MONA_INKS[INK_KEYS[index]].bot;
const inkHex = index => MONA_INKS[INK_KEYS[index]].hex;

// A colour of the photograph (CIE Lab, lightly blurred) and the ink that stands
// for it in each zone: inside the head-and-hair ellipse, above the horizon,
// below it.
const MONA_COLOURS = [
  { lab: [4, 6, -10], hair: 'Z2', far: 'Z2', near: 'Z2' },
  { lab: [8, 10, -12], hair: 'Z2', far: 'Z2', near: 'Z2' },
  { lab: [10, 10, -5], hair: 'Z1', far: 'F3', near: 'F3' },
  { lab: [17, 9, -5], hair: 'Z1', far: 'F2', near: 'F2' },
  { lab: [17, 12, 5], hair: 'Z1', far: 'F2', near: 'F2' },
  { lab: [25, 9, 11], hair: 'Z0', far: 'F1', near: 'F1' },
  { lab: [32, 14, 24], hair: 'P3', far: 'P2', near: 'P2' },
  { lab: [44, 11, 34], hair: 'P1', far: 'P1', near: 'P1' },
  { lab: [58, 9, 45], hair: 'P4', far: 'P4', near: 'P4' },
  { lab: [75, 3, 50], hair: 'P0', far: 'P0', near: 'P0' },
  { lab: [37, -7, 14], hair: 'M2', far: 'M2', near: 'F1' },
  { lab: [47, -9, 20], hair: 'M1', far: 'M1', near: 'F0' },
  { lab: [56, -11, 27], hair: 'M0', far: 'M0', near: 'F0' },
];
// Ellipses are [cx, cy, rx, ry] as fractions of the picture.
const HAIR = [0.47, 0.30, 0.27, 0.235];
const HORIZON = 0.43;
const DETAIL = [
  [0.455, 0.265, 0.15, 0.125], // the face
  [0.42, 0.81, 0.24, 0.10], // the hands
];
const inEllipse = ([cx, cy, rx, ry], x, y) => ((x / GRID.w - cx) / rx) ** 2 + ((y / GRID.h - cy) / ry) ** 2 <= 1;
const inDetail = (x, y) => DETAIL.some(ellipse => inEllipse(ellipse, x, y));
const regionInDetail = region => inDetail((region.x0 + region.x1) / 2, (region.y0 + region.y1) / 2);

const MARKER = [28, 13, 6]; // grid px: block-in, shapes, details
const MIN_AREA = [200, 50, 14]; // the smallest region each of those markers bothers with
const BRIDGE = [0, 4, 20]; // how many points the pen stays down across paper that is already right
const MIN_STROKE = [0, 0.6, 2]; // the shortest touch of each marker, in marker widths
const FINE_TOUCH = 1; // in the face and hands the fine marker's touches may be this short (in marker widths)
const JOIN = 3; // fine marker: a stroke that ends within this many marker widths of the next one's start runs on into it
const FINE_OUTSIDE = 60; // outside the face and hands the fine marker skips regions under this area
const TOUCH_UP_AREA = 14; // a bare patch this large gets a line down its middle
// Outside the face and hands a bare speck smaller than `area` whose line would
// be shorter than `line` is left alone: a dab there is a twitch, not a stroke.
const TOUCH_SPECK = { area: 30, line: 8 };
const LINE = { marker: 2.4, lip: 3.0, inside: 3.2, outside: 7.5, shortest: 6 };
const MOUTH = { x: 0.447, y: 0.327, rx: 0.05, ry: 0.012 };
// The valley tracing draws each eye as three lid lines and no iris, which
// reads as asleep. Two dabs, read off the reference at the working grid, open
// them; they are the last marks of the picture.
const EYES = [[0.402, 0.233], [0.506, 0.233]];
const EYE_MARKER = 5;

// The photograph on the working grid as CIE Lab, blurred by `sigma`.
async function labAt(sigma) {
  const { w, h } = GRID;
  const rgb = await sharp(REFERENCE).resize(w, h, { fit: 'fill', kernel: 'lanczos3' }).blur(sigma)
    .removeAlpha().toColourspace('srgb').raw().toBuffer();
  const lab = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i += 1) lab.set(rgbToLab(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]), i * 3);
  return lab;
}

// Every pixel takes the ink of the nearest reference colour, for its zone.
function classify(lab) {
  const { w, h } = GRID;
  const map = new Int16Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    const x = i % w;
    const y = (i - x) / w;
    let best = MONA_COLOURS[0];
    let bestDistance = Infinity;
    for (const colour of MONA_COLOURS) {
      const distance = (lab[i * 3] - colour.lab[0]) ** 2 + (lab[i * 3 + 1] - colour.lab[1]) ** 2 + (lab[i * 3 + 2] - colour.lab[2]) ** 2;
      if (distance < bestDistance) { bestDistance = distance; best = colour; }
    }
    const zone = inEllipse(HAIR, x, y) ? 'hair' : (y < HORIZON * h ? 'far' : 'near');
    map[i] = INK[best[zone]];
  }
  return map;
}

// 3 x 3 majority vote: a pixel changes only to an ink with at least two more
// votes than its own.
function majority(map) {
  const { w, h } = GRID;
  const next = Int16Array.from(map);
  const votes = new Int32Array(INK_KEYS.length);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      votes.fill(0);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) votes[map[(y + dy) * w + x + dx]] += 1;
        }
      }
      const own = map[y * w + x];
      let best = own;
      for (let ink = 0; ink < votes.length; ink += 1) if (votes[ink] > votes[best]) best = ink;
      if (votes[best] >= votes[own] + 2) next[y * w + x] = best;
    }
  }
  return next;
}

// Folds every island smaller than limitOf(region) into the ink it touches most.
function foldIslands(map, limitOf) {
  const { w, h } = GRID;
  const { labels, regions } = components(map, w, h);
  for (const region of regions) {
    if (region.area >= limitOf(region)) continue;
    const mark = region.id + 1;
    const votes = new Int32Array(INK_KEYS.length);
    for (let y = Math.max(0, region.y0 - 1); y <= Math.min(h - 1, region.y1 + 1); y += 1) {
      for (let x = Math.max(0, region.x0 - 1); x <= Math.min(w - 1, region.x1 + 1); x += 1) {
        const i = y * w + x;
        if (labels[i] === mark) continue;
        const touches = (x > 0 && labels[i - 1] === mark) || (x < w - 1 && labels[i + 1] === mark)
          || (y > 0 && labels[i - w] === mark) || (y < h - 1 && labels[i + w] === mark);
        if (touches) votes[map[i]] += 1;
      }
    }
    let best = region.value;
    let most = 0;
    for (let ink = 0; ink < votes.length; ink += 1) if (votes[ink] > most) { most = votes[ink]; best = ink; }
    for (let y = region.y0; y <= region.y1; y += 1) {
      for (let x = region.x0; x <= region.x1; x += 1) if (labels[y * w + x] === mark) map[y * w + x] = best;
    }
  }
  return map;
}

async function buildMona() {
  checkSource(REFERENCE, SOURCES.mona, 'the Mona Lisa reference', 'Pass --ref <jpg>. ASSET_CREDITS.md says where the photograph came from.');
  const { w, h } = GRID;
  const rand = seeded(MONA_SEED);

  // The target: which ink belongs where. Fine blur in the face and hands,
  // coarser everywhere else, so the detail goes where it is worth it.
  const fine = await labAt(1.3);
  const coarse = await labAt(2.6);
  const lab = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i += 1) {
    const source = inDetail(i % w, Math.floor(i / w)) ? fine : coarse;
    lab[i * 3] = source[i * 3];
    lab[i * 3 + 1] = source[i * 3 + 1];
    lab[i * 3 + 2] = source[i * 3 + 2];
  }
  const target = foldIslands(majority(majority(classify(lab))), region => (regionInDetail(region) ? 4 : 12));

  // Three passes against a simulated sheet, big marker first. Each pass paints
  // only final colours in their final places: the big marker the insides of
  // big shapes, the medium one the narrower shapes and the rims, the fine one
  // what is left in the face and hands.
  // Is the straight line from a to b on that ink's own ground all the way?
  const inside = (a, b, ink) => {
    const steps = Math.max(1, Math.ceil(span(a, b)));
    for (let i = 0; i <= steps; i += 1) {
      const x = Math.round(a[0] + ((b[0] - a[0]) * i) / steps);
      const y = Math.round(a[1] + ((b[1] - a[1]) * i) / steps);
      if (x < 0 || y < 0 || x >= w || y >= h || target[y * w + x] !== ink) return false;
    }
    return true;
  };
  const paper = new Int16Array(w * h).fill(-1); // the ink on every pixel; -1 is bare paper
  const jobs = BOTS.map(() => [[], [], [], []]); // jobs[bot][phase]
  const coverage = [];
  const { labels, regions } = components(target, w, h);
  for (let phase = 0; phase < 3; phase += 1) {
    const brush = MARKER[phase];
    const bleed = 0.16 * brush;
    const fresh = [];
    for (const region of regions) {
      if (region.area < MIN_AREA[phase]) continue;
      if (phase === 2 && region.area < FINE_OUTSIDE && !regionInDetail(region)) continue;
      const crop = regionMask(labels, w, region, 2);
      // Where is this region still not its own colour?
      const need = new Uint8Array(crop.w * crop.h);
      let wrong = 0;
      for (let y = 0; y < crop.h; y += 1) {
        for (let x = 0; x < crop.w; x += 1) {
          if (!crop.mask[y * crop.w + x] || paper[(y + crop.oy) * w + x + crop.ox] === region.value) continue;
          need[y * crop.w + x] = 1;
          wrong += 1;
        }
      }
      if (wrong < MIN_AREA[phase] / 2) continue;
      const dist = distanceField(crop.mask, crop.w, crop.h);
      const strokes = [];
      // A long region is cut into roundish patches, so the loops stay compact.
      for (const patch of splitLong(crop.mask, crop.w, crop.h, { brush, rand })) {
        let lines = contourFill(patch, crop.w, crop.h, brush, { bleed, rand, dist: patch === crop.mask ? dist : undefined });
        // The fine marker works in long strokes: it stays down across paper
        // that is already right, and outside the face and hands it does not
        // bother with a touch shorter than two of its widths.
        const shortest = phase === 2 && regionInDetail(region) ? FINE_TOUCH : MIN_STROKE[phase];
        if (phase > 0) lines = keepNeeded(lines, need, crop.w, crop.h, brush, { bridge: BRIDGE[phase], minLength: shortest * brush, dots: false });
        for (const points of lines) strokes.push({ width: brush, points: points.map(([x, y]) => [x + crop.ox, y + crop.oy]) });
      }
      if (strokes.length) fresh.push({ ink: region.value, strokes: phase === 2 ? joinStrokes(strokes, JOIN * brush, (a, b) => inside(a, b, region.value)) : strokes });
    }
    for (const job of fresh) {
      for (const stroke of job.strokes) stamp(paper, w, h, stroke.points, stroke.width, job.ink);
      jobs[inkBot(job.ink)][phase].push(job);
    }
    coverage.push(paper.reduce((bare, ink) => bare + (ink < 0 ? 1 : 0), 0) / (w * h));
  }

  // Touch-up, still with the fine marker: one line down the middle of every
  // sliver of paper that is left, in the ink that belongs under it.
  {
    const bare = Uint8Array.from(paper, ink => (ink < 0 ? 1 : 0));
    const left = components(bare, w, h, value => value === 0);
    for (const region of left.regions) {
      if (region.area < TOUCH_UP_AREA) continue;
      const crop = regionMask(left.labels, w, region, 2);
      for (const path of tracePaths(thin(crop.mask, crop.w, crop.h), crop.w, crop.h, 2)) {
        const points = smooth(resample(path, 2.5), 1).map(([x, y]) => [x + crop.ox, y + crop.oy]);
        if (pathLength(points) < TOUCH_SPECK.line && region.area < TOUCH_SPECK.area && !inDetail(points[0][0], points[0][1])) continue;
        const votes = new Int32Array(INK_KEYS.length);
        for (const [x, y] of points) votes[target[Math.round(y) * w + Math.round(x)]] += 1;
        let ink = 0;
        for (let candidate = 0; candidate < votes.length; candidate += 1) if (votes[candidate] > votes[ink]) ink = candidate;
        stamp(paper, w, h, points, MARKER[2], ink);
        jobs[inkBot(ink)][2].push({ ink, strokes: [{ width: MARKER[2], points }] });
      }
    }
    coverage.push(paper.reduce((count, ink) => count + (ink < 0 ? 1 : 0), 0) / (w * h));
  }

  // The dark lines (eyelids, nose, mouth, fingers): valleys of the lightness,
  // thinned to pen strokes. The mouth gets one pink stroke.
  {
    const narrow = await labAt(0.9);
    const wide = await labAt(1.98);
    const valley = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      const depth = wide[i * 3] - narrow[i * 3]; // positive where a pixel is darker than its surroundings
      if (depth > (inDetail(i % w, Math.floor(i / w)) ? LINE.inside : LINE.outside)) valley[i] = 1;
    }
    for (const path of tracePaths(thin(valley, w, h), w, h, 5)) {
      const points = smooth(resample(path, 2.2), 2);
      if (pathLength(points) < LINE.shortest) continue;
      const middle = points[Math.floor(points.length / 2)];
      const lip = Math.abs(middle[0] / w - MOUTH.x) < MOUTH.rx && Math.abs(middle[1] / h - MOUTH.y) < MOUTH.ry;
      jobs[ZED][3].push({ ink: lip ? INK.Z3 : INK.Z2, strokes: [{ width: lip ? LINE.lip : LINE.marker, points }] });
    }
  }

  // Order: every bot walks each phase's jobs as a tour from where it stopped.
  const bots = jobs.map((phases, bot) => {
    let pen = [w * (0.15 + 0.23 * bot), -20];
    return phases.map((list) => {
      const walked = tour(list, pen, true);
      pen = walked.pen;
      return walked.ordered;
    });
  });
  // The eyes come after the tour, left then right: dotting them is the last
  // thing that happens in the picture.
  for (const [x, y] of EYES) {
    bots[ZED][3].push({ ink: INK.Z2, strokes: [{ width: EYE_MARKER, points: [[x * w, y * h], [x * w + 0.5, y * h]] }] });
  }

  const plan = encodePlan('mona-lisa', w, h,
    bots.map(phases => phases.map(list => list.map(job => ({ ink: inkHex(job.ink), strokes: job.strokes })))),
    INK_KEYS.map(key => MONA_INKS[key].hex));
  const text = moduleText(plan);
  const result = report(plan, text, BUDGET.monaGzip, BUDGET.monaRaw);
  if (!result) return;
  say(`  paper still bare after block-in ${percent(coverage[0])}, shapes ${percent(coverage[1])}, details ${percent(coverage[2])}, touch-up ${percent(coverage[3])}`);
  let right = 0;
  for (let i = 0; i < w * h; i += 1) if (paper[i] === target[i]) right += 1;
  say(`  pixels in their target ink before the lines: ${percent(right / (w * h))}`);
  say(`  wrote ${writeOut('src/data/poster/monaLisa.js', text)}`);

  // What the tests ask of this picture, checked here too.
  const { scene, lengths, total } = result;
  if (scene.phases.length !== 4) problems.push(`mona-lisa: ${scene.phases.length} phases, expected 4`);
  BOTS.forEach((bot, index) => {
    const used = new Set(scene.phases.flatMap(perBot => perBot[index].map(job => job.ink)));
    for (const ink of bot.inks) if (!used.has(ink)) problems.push(`mona-lisa: ${bot.name} never uses its own ink ${ink}`);
    for (const ink of used) if (!INK_KEYS.some(key => MONA_INKS[key].hex === ink && MONA_INKS[key].bot === index)) problems.push(`mona-lisa: ${bot.name} paints with ${ink}, which is not one of its inks`);
    const share = lengths[index].reduce((sum, value) => sum + value, 0) / total;
    if (share < BUDGET.botShare) problems.push(`mona-lisa: ${bot.name} paints only ${percent(share)} of the picture`);
  });
}

// ---- main -------------------------------------------------------------------

const [command, which] = args;
const wanted = command === 'all' ? ['mona', 'snail', 'whale']
  : command === 'mona' ? ['mona']
    : command === 'sheet' && SHEETS[which] ? [which]
      : null;
if (!wanted) {
  console.error('usage: node scripts/poster/build.mjs mona [--ref <jpg>] | sheet snail|whale [--library <dir>] | all [--library <dir>]   (add --out <dir> to write elsewhere)');
  process.exit(2);
}
try {
  for (const name of wanted) {
    if (name === 'mona') await buildMona();
    else await buildSheet(name);
  }
} catch (error) {
  console.error(`\nStopped: ${error.message}`);
  process.exit(1);
}
if (problems.length) {
  console.error(`\n${problems.length} problem${problems.length === 1 ? '' : 's'}:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
say('\nAll plans are valid and within their budgets.');
