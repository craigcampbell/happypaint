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
import { fileURLToPath, pathToFileURL } from 'node:url';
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
function report(plan, text, gzipLimit, rawLimit, entry = POSTER_PICTURES.find(candidate => candidate.id === plan.id)) {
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

// Paints an ink-target map (one ink index per grid pixel, or -1 for paper that
// stays bare) the way the Mona Lisa is painted: three passes against a
// simulated sheet, big marker first. Each pass paints only final colours in
// their final places: the big marker the insides of big shapes, the medium one
// the narrower shapes and the rims, the fine one what is left (everywhere in
// `detail`, only the larger regions outside it). Then a touch-up: one line down
// the middle of every sliver of paper that is left, in the ink that belongs
// under it. Returns { jobs, paper, coverage }: jobs[bot][pass] in grid pixels
// (pass 0 to 2), the ink on every pixel (-1 bare) and the share of the grid
// still bare after each pass and after the touch-up.
//   markers, minArea, bridge, minStroke   per pass (MARKER, MIN_AREA, BRIDGE, MIN_STROKE)
//   fineTouch, fineOutside, join, touchUpArea, touchSpeck   as the Mona Lisa's constants
function paintTarget(target, {
  w, h, rand, inkCount, inkBot, detail = () => false,
  markers = MARKER, minArea = MIN_AREA, bridge = BRIDGE, minStroke = MIN_STROKE,
  fineTouch = FINE_TOUCH, fineOutside = FINE_OUTSIDE, join = JOIN, touchUpArea = TOUCH_UP_AREA, touchSpeck = TOUCH_SPECK,
}) {
  const regionInside = region => detail((region.x0 + region.x1) / 2, (region.y0 + region.y1) / 2);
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
  const { labels, regions } = components(target, w, h, value => value < 0);
  for (let phase = 0; phase < 3; phase += 1) {
    const brush = markers[phase];
    const bleed = 0.16 * brush;
    const fresh = [];
    for (const region of regions) {
      if (region.area < minArea[phase]) continue;
      if (phase === 2 && region.area < fineOutside && !regionInside(region)) continue;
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
      if (wrong < minArea[phase] / 2) continue;
      const dist = distanceField(crop.mask, crop.w, crop.h);
      const strokes = [];
      // A long region is cut into roundish patches, so the loops stay compact.
      for (const patch of splitLong(crop.mask, crop.w, crop.h, { brush, rand })) {
        let lines = contourFill(patch, crop.w, crop.h, brush, { bleed, rand, dist: patch === crop.mask ? dist : undefined });
        // The fine marker works in long strokes: it stays down across paper
        // that is already right, and outside the detail areas it does not
        // bother with a touch shorter than two of its widths.
        const shortest = phase === 2 && regionInside(region) ? fineTouch : minStroke[phase];
        if (phase > 0) lines = keepNeeded(lines, need, crop.w, crop.h, brush, { bridge: bridge[phase], minLength: shortest * brush, dots: false });
        for (const points of lines) strokes.push({ width: brush, points: points.map(([x, y]) => [x + crop.ox, y + crop.oy]) });
      }
      if (strokes.length) fresh.push({ ink: region.value, strokes: phase === 2 ? joinStrokes(strokes, join * brush, (a, b) => inside(a, b, region.value)) : strokes });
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
    const bare = Uint8Array.from(paper, (ink, i) => (ink < 0 && target[i] >= 0 ? 1 : 0));
    const left = components(bare, w, h, value => value === 0);
    for (const region of left.regions) {
      if (region.area < touchUpArea) continue;
      const crop = regionMask(left.labels, w, region, 2);
      for (const path of tracePaths(thin(crop.mask, crop.w, crop.h), crop.w, crop.h, 2)) {
        const points = smooth(resample(path, 2.5), 1).map(([x, y]) => [x + crop.ox, y + crop.oy]);
        if (pathLength(points) < touchSpeck.line && region.area < touchSpeck.area && !detail(points[0][0], points[0][1])) continue;
        const votes = new Int32Array(inkCount);
        for (const [x, y] of points) {
          const ink = target[Math.round(y) * w + Math.round(x)];
          if (ink >= 0) votes[ink] += 1;
        }
        let ink = 0;
        for (let candidate = 0; candidate < votes.length; candidate += 1) if (votes[candidate] > votes[ink]) ink = candidate;
        if (!votes[ink]) continue;
        stamp(paper, w, h, points, markers[2], ink);
        jobs[inkBot(ink)][2].push({ ink, strokes: [{ width: markers[2], points }] });
      }
    }
    coverage.push(paper.reduce((count, ink) => count + (ink < 0 ? 1 : 0), 0) / (w * h));
  }
  return { jobs, paper, coverage };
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

  const { jobs, paper, coverage } = paintTarget(target, {
    w, h, rand, inkCount: INK_KEYS.length, inkBot, detail: inDetail,
  });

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

// ---- holiday pictures (docs/specs/holiday.md 5) --------------------------------
// Original drawings made for Drawesome: a Christmas tree for the poster, a Santa
// hat for the Mona Lisa and one for the whale on the Jam Pass postcard. Each is
// a vector scene: areas are rasterised in order (later over earlier) into an
// ink-target map and painted by paintTarget like the Mona Lisa; lines and dabs
// are direct strokes. Every ink has one owner bot.

const TREE_SEED = 20261225;
const HAT_SEED = 20261224;
const WHALE_HAT_SEED = 20261226;
const HOLIDAY_BUDGET = { treeGzip: 12 * KB, treeRaw: 40 * KB, monaHatGzip: 3 * KB, whaleHatGzip: 2.5 * KB };

const TREE_INKS = {
  sky: { bot: ZED, hex: '#5b34c0' }, // dusk sky, top
  blue: { bot: MOMO, hex: BOTS[MOMO].inks[0] }, // the lower sky, blue baubles
  glow: { bot: PIP, hex: '#ffbb5c' }, // the glow along the horizon
  tree: { bot: FERN, hex: BOTS[FERN].inks[0] }, // the tiers
  shade: { bot: FERN, hex: '#16865a' }, // their shadow side
  lime: { bot: FERN, hex: BOTS[FERN].inks[1] }, // their lit edge
  trunk: { bot: PIP, hex: '#a93a22' },
  pale: { bot: PIP, hex: '#ffdc9c' }, // moon, garland, the star's heart
  red: { bot: PIP, hex: BOTS[PIP].inks[0] },
  gold: { bot: PIP, hex: BOTS[PIP].inks[1] }, // the star
  violet: { bot: ZED, hex: BOTS[ZED].inks[1] },
  pink: { bot: ZED, hex: BOTS[ZED].inks[0] },
  dark: { bot: ZED, hex: '#2d1668' }, // the outlines (the Mona Lisa's detail ink)
  cyan: { bot: MOMO, hex: BOTS[MOMO].inks[1] },
  snow: { bot: MOMO, hex: '#bfecf3' }, // snow shadow
  white: { bot: MOMO, hex: '#fffdf6' }, // snowflakes, fur
};
const HAT_INKS = {
  red: { bot: PIP, hex: BOTS[PIP].inks[0] },
  fold: { bot: PIP, hex: '#a93a22' },
  fur: { bot: MOMO, hex: '#fffdf6' },
  shade: { bot: MOMO, hex: '#bfecf3' },
  outline: { bot: ZED, hex: '#2d1668' },
  ink: { bot: ZED, hex: '#181916' },
};

// ---- vector helpers (grid pixels; a pixel's centre is its whole coordinate) ----
const rotation = (centre, degrees) => {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return ([x, y]) => [centre[0] + (x - centre[0]) * c - (y - centre[1]) * s, centre[1] + (x - centre[0]) * s + (y - centre[1]) * c];
};
const quadratic = (a, c, b, n = 16) => Array.from({ length: n + 1 }, (_, i) => {
  const t = i / n;
  const u = 1 - t;
  return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
});
const oval = (cx, cy, rx, ry, n = 48, from = 0, to = 2 * Math.PI) => Array.from({ length: n }, (_, i) => {
  const t = from + ((to - from) * i) / (to === 2 * Math.PI ? n : n - 1);
  return [cx + Math.cos(t) * rx, cy + Math.sin(t) * ry];
});
// A wobbly edge: every point pushed along the outline's normal by a seeded bump.
const bumpy = (points, amount, rand, bumps) => points.map(([x, y], i) => {
  const a = points[(i - 1 + points.length) % points.length];
  const b = points[(i + 1) % points.length];
  const nx = b[1] - a[1];
  const ny = a[0] - b[0];
  const n = Math.hypot(nx, ny) || 1;
  const push = amount * (0.6 * Math.sin((i / points.length) * Math.PI * 2 * bumps) + 0.4 * (rand() * 2 - 1));
  return [x + (nx / n) * push, y + (ny / n) * push];
});

// Even-odd fill of a closed polygon; `ink(x, y)` gives the value per pixel.
function fillPolygon(target, w, h, points, ink) {
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [, y] of points) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  for (let y = Math.max(0, Math.ceil(y0)); y <= Math.min(h - 1, Math.floor(y1)); y += 1) {
    const xs = [];
    for (let i = 0; i < points.length; i += 1) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % points.length];
      if ((ay <= y) !== (by <= y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      for (let x = Math.max(0, Math.ceil(xs[k])); x <= Math.min(w - 1, Math.floor(xs[k + 1])); x += 1) target[y * w + x] = ink(x, y);
    }
  }
}

// A scene into { target, lines }: target holds ink indexes (-1 = paper), lines
// are the direct strokes { phase, key, width, points } in grid pixels. A shape:
//   { area: points, ink: key | (x, y) => key | null }   null leaves paper
//   { line: points, ink: key, width, phase, raw? }      smoothed unless raw
//   { dab: [x, y], r, ink, phase }                      a two-loop spiral
function rasterScene(shapes, w, h, keys) {
  const target = new Int16Array(w * h).fill(-1);
  const lines = [];
  const index = key => (key === null ? -1 : keys.indexOf(key));
  for (const shape of shapes) {
    if (shape.area) {
      const pick = typeof shape.ink === 'function' ? shape.ink : () => shape.ink;
      fillPolygon(target, w, h, shape.area, (x, y) => index(pick(x, y)));
    } else if (shape.line) {
      const points = shape.raw ? shape.line : smooth(resample(shape.line, Math.max(1.2, shape.width * 0.6)), 2);
      lines.push({ phase: shape.phase, key: shape.ink, width: shape.width, points });
    } else if (shape.dab) {
      const [cx, cy] = shape.dab;
      const turns = 2;
      const n = 22;
      const points = Array.from({ length: n + 1 }, (_, i) => {
        const t = i / n;
        const a = t * turns * 2 * Math.PI;
        const r = shape.r * (0.12 + 0.42 * t);
        return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
      });
      lines.push({ phase: shape.phase, key: shape.ink, width: shape.r * 0.95, points });
    }
  }
  return { target, lines };
}

// Paints a scene: areas by paintTarget into passes 0 to 2 (mapped to the
// scene's own phases by `passPhase`), lines in their phase. Returns
// jobs[bot][phase] with inks as hex.
function paintScene(scene, { w, h, keys, inks, rand, phases, passPhase = pass => pass, fill = {} }) {
  const inkBotOf = index => inks[keys[index]].bot;
  const jobs = BOTS.map(() => Array.from({ length: phases }, () => []));
  const { target, lines } = rasterScene(scene, w, h, keys);
  const painted = paintTarget(target, { w, h, rand, inkCount: keys.length, inkBot: inkBotOf, ...fill });
  painted.jobs.forEach((passes, bot) => passes.forEach((list, pass) => {
    for (const job of list) jobs[bot][passPhase(pass)].push({ ink: inks[keys[job.ink]].hex, strokes: job.strokes });
  }));
  for (const line of lines) {
    jobs[inks[line.key].bot][line.phase].push({ ink: inks[line.key].hex, strokes: [{ width: line.width, points: line.points }] });
  }
  return { jobs, target, paper: painted.paper, coverage: painted.coverage };
}

// Orders each bot's jobs, phase by phase, as a tour from where it enters.
function walk(jobs, w) {
  return jobs.map((phases, bot) => {
    let pen = [w * (0.15 + 0.23 * bot), -20];
    return phases.map((list) => {
      const walked = tour(list, pen, true);
      pen = walked.pen;
      return walked.ordered;
    });
  });
}

// Whole-plan checks shared by the three pictures: every bot paints with its own
// inks only, and (for the tree) a fair share.
function holidayChecks(id, scene, lengths, total, inks, minShare) {
  BOTS.forEach((bot, index) => {
    const used = new Set(scene.phases.flatMap(perBot => perBot[index].map(job => job.ink)));
    for (const ink of used) if (!Object.values(inks).some(entry => entry.hex === ink && entry.bot === index)) problems.push(`${id}: ${bot.name} paints with ${ink}, which is not one of its inks`);
    if (minShare) {
      const share = lengths[index].reduce((sum, value) => sum + value, 0) / total;
      if (share < minShare) problems.push(`${id}: ${bot.name} paints only ${percent(share)} of the picture`);
    }
  });
}

// ---- the Christmas tree ----------------------------------------------------------
// Paper 672 x 1000 plan units, the Mona Lisa's (so the poster places it the same
// way), worked on her 336 x 500 grid. Fractions of the paper below.
function treeScene(rand) {
  const { w, h } = GRID;
  const X = f => f * w;
  const Y = f => f * h;
  const shapes = [];
  const area = (points, ink) => shapes.push({ area: points, ink });
  const line = (points, ink, width, phase = 3) => shapes.push({ line: points, ink, width, phase });
  // Sky: blue below, deep purple above, meeting along a soft wave.
  area([[-2, Y(0.2)], [w + 2, Y(0.2)], [w + 2, Y(0.76)], [-2, Y(0.76)]], 'blue');
  const wave = Array.from({ length: 25 }, (_, i) => [X(i / 24), Y(0.33 + 0.016 * Math.sin(i * 0.55 + 0.6))]);
  area([[-2, -2], [w + 2, -2], ...wave.slice().reverse()], 'sky');
  // The warm glow along the horizon, behind the hill.
  const glowTop = Array.from({ length: 25 }, (_, i) => [X(i / 24), Y(0.645 + 0.008 * Math.sin(i * 0.9))]);
  area([...glowTop, [w + 2, Y(0.8)], [-2, Y(0.8)]], 'glow');
  // The moon, low in the corner of the sky.
  area(oval(X(0.83), Y(0.11), X(0.055), X(0.055)), 'pale');
  // The snowy hill: paper. Its crest is a little higher in the middle.
  const crest = Array.from({ length: 33 }, (_, i) => {
    const f = i / 32;
    return [X(f), Y(0.76 - 0.06 * Math.sin(f * Math.PI) + 0.004 * Math.sin(i * 1.7))];
  });
  area([...crest, [w + 2, h + 2], [-2, h + 2]], null);
  // The snow's shadow under the tree.
  area(oval(X(0.5), Y(0.865), X(0.31), Y(0.028)), 'snow');
  // The trunk, then the tiers over it (bottom tier first, the top tier over all).
  area([[X(0.455), Y(0.66)], [X(0.545), Y(0.66)], [X(0.55), Y(0.8)], [X(0.45), Y(0.8)]], 'trunk');
  const tiers = [
    { apex: 0.40, base: 0.70, half: 0.35, scallops: 5 },
    { apex: 0.27, base: 0.525, half: 0.26, scallops: 4 },
    { apex: 0.165, base: 0.365, half: 0.17, scallops: 3 },
  ];
  const edges = [];
  for (const tier of tiers) {
    const cx = X(0.5);
    const top = [cx, Y(tier.apex)];
    const left = [cx - X(tier.half), Y(tier.base)];
    const right = [cx + X(tier.half), Y(tier.base)];
    const height = Y(tier.base) - Y(tier.apex);
    // Gently curved flanks, flicking out at the bottom corners.
    const leftSide = quadratic(top, [cx - X(tier.half) * 0.36, Y(tier.apex) + height * 0.62], left, 18);
    const rightSide = quadratic(right, [cx + X(tier.half) * 0.36, Y(tier.apex) + height * 0.62], top, 18);
    // The scalloped hem, left to right, each scallop bulging down.
    const hem = [];
    for (let k = 0; k < tier.scallops; k += 1) {
      const a = [left[0] + ((right[0] - left[0]) * k) / tier.scallops, left[1]];
      const b = [left[0] + ((right[0] - left[0]) * (k + 1)) / tier.scallops, left[1]];
      const depth = ((b[0] - a[0]) * 0.32);
      const arc = quadratic(a, [(a[0] + b[0]) / 2, a[1] + depth * 2], b, 10);
      hem.push(...(k ? arc.slice(1) : arc));
    }
    const outline = [...leftSide, ...hem.slice(1), ...rightSide.slice(1, -1)];
    // Light from the upper left: a band along the hem (echoing its scallops)
    // and the right flank are in shadow.
    const half = y => X(tier.half) * Math.max(0, (y - Y(tier.apex)) / height);
    const hemAt = (x) => {
      let best = hem[0];
      for (const point of hem) if (Math.abs(point[0] - x) < Math.abs(best[0] - x)) best = point;
      return best[1];
    };
    area(outline, (x, y) => (y > hemAt(x) - height * 0.27 || x > cx + 0.42 * half(y) + 2 ? 'shade' : 'tree'));
    edges.push({ tier, hem, leftSide, cx, height });
  }
  // Presents on the snow, each a box with a lid line.
  const boxes = [
    { x0: 0.235, x1: 0.385, y0: 0.755, y1: 0.86, ink: 'red', ribbon: 'gold' },
    { x0: 0.605, x1: 0.725, y0: 0.775, y1: 0.86, ink: 'violet', ribbon: 'pink' },
    { x0: 0.395, x1: 0.47, y0: 0.805, y1: 0.87, ink: 'cyan', ribbon: 'blue' },
  ];
  for (const box of boxes) area([[X(box.x0), Y(box.y0)], [X(box.x1), Y(box.y0)], [X(box.x1), Y(box.y1)], [X(box.x0), Y(box.y1)]], box.ink);

  // ---- phase 3: lines --------------------------------------------------------------
  // Lit edges along the left flank of each tier.
  for (const { leftSide } of edges) {
    const run = leftSide.slice(6, 13).map(([x, y]) => [x + 7, y + 1]);
    line(run, 'lime', 3.2);
  }
  // Garlands swooping across the two lower tiers.
  const garland = (tier, y0, y1, sag) => {
    const { apex, base, half } = tiers[tier];
    const xAt = (y, side) => 0.5 + side * half * ((y - apex) / (base - apex)) * 0.84;
    const a = [X(xAt(y0, -1)), Y(y0)];
    const b = [X(xAt(y1, 1)), Y(y1)];
    line(quadratic(a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + Y(sag) * 2], b, 20), 'pale', 3.4);
  };
  garland(1, 0.43, 0.475, 0.03);
  garland(0, 0.585, 0.645, 0.03);
  // Baubles, each by the bot whose colour it is.
  const baubles = [
    [0.45, 0.30, 'red'], [0.555, 0.335, 'cyan'],
    [0.40, 0.455, 'pink'], [0.53, 0.405, 'gold'], [0.62, 0.49, 'blue'],
    [0.33, 0.655, 'gold'], [0.45, 0.575, 'violet'], [0.585, 0.625, 'red'], [0.69, 0.672, 'cyan'],
  ];
  for (const [x, y, ink] of baubles) shapes.push({ dab: [X(x), Y(y)], r: X(0.024), ink, phase: 3 });
  // Ribbons: a cross on each box and a two-loop bow on its lid.
  for (const box of boxes) {
    const mx = X((box.x0 + box.x1) / 2);
    const my = Y((box.y0 + box.y1) / 2);
    line([[mx, Y(box.y0) + 1], [mx, Y(box.y1) - 1]], box.ribbon, 3, 3);
    line([[X(box.x0) + 1, my], [X(box.x1) - 1, my]], box.ribbon, 3, 3);
    const top = Y(box.y0);
    const loop = side => Array.from({ length: 13 }, (_, i) => {
      const t = (i / 12) * 2 * Math.PI;
      return [mx + side * (5 - 5 * Math.cos(t)), top - 4 - 4 * Math.sin(t) * side * -1];
    });
    shapes.push({ line: loop(1), ink: box.ribbon, width: 2.6, phase: 3, raw: true });
    shapes.push({ line: loop(-1), ink: box.ribbon, width: 2.6, phase: 3, raw: true });
  }
  // Snowflakes in the sky: three crossing strokes each.
  const flakes = [[0.12, 0.10, 0.04], [0.30, 0.055, 0.032], [0.21, 0.27, 0.036], [0.08, 0.47, 0.034], [0.70, 0.23, 0.03], [0.91, 0.35, 0.04], [0.80, 0.53, 0.034]];
  for (const [x, y, size] of flakes) {
    const r = X(size) / 2;
    const turn = rand() * Math.PI;
    for (let k = 0; k < 3; k += 1) {
      const a = turn + (k * Math.PI) / 3;
      shapes.push({ line: [[X(x) - Math.cos(a) * r, Y(y) - Math.sin(a) * r], [X(x) + Math.cos(a) * r, Y(y) + Math.sin(a) * r]], ink: 'white', width: 2.2, phase: 3, raw: true });
    }
  }
  // Outlines: each tier's hem, the trunk's sides, the boxes.
  for (const { hem } of edges) line(hem, 'dark', 2.4);
  // (from just under the hem: the bottom tier's scallops meet at x 0.43 and 0.57)
  line([[X(0.452), Y(0.738)], [X(0.45), Y(0.8)]], 'dark', 2.4);
  line([[X(0.548), Y(0.738)], [X(0.55), Y(0.8)]], 'dark', 2.4);
  // Soft drifts in the snow.
  line(quadratic([X(0.06), Y(0.93)], [X(0.2), Y(0.9)], [X(0.36), Y(0.935)], 12), 'snow', 3.4);
  line(quadratic([X(0.62), Y(0.95)], [X(0.8), Y(0.915)], [X(0.95), Y(0.94)], 12), 'snow', 3.4);
  for (const box of boxes) {
    shapes.push({ line: [[X(box.x0), Y(box.y0)], [X(box.x1), Y(box.y0)], [X(box.x1), Y(box.y1)], [X(box.x0), Y(box.y1)], [X(box.x0), Y(box.y0)]], ink: 'dark', width: 2.4, phase: 3, raw: true });
  }
  return shapes;
}

// The star: five points, painted last with loops of gold and a pale heart.
function starStrokes() {
  const { w, h } = GRID;
  const cx = 0.5 * w;
  const cy = 0.135 * h;
  const outer = 0.078 * w;
  const inner = 0.034 * w;
  const points = Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const r = i % 2 ? inner : outer;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
  const pad = 4;
  const x0 = Math.floor(cx - outer) - pad;
  const y0 = Math.floor(cy - outer) - pad;
  const cw = Math.ceil(2 * outer) + 2 * pad;
  const mask = new Uint8Array(cw * cw);
  fillPolygon(mask, cw, cw, points.map(([x, y]) => [x - x0, y - y0]), () => 1);
  const brush = 4.5;
  const rings = contourFill(mask, cw, cw, brush, { bleed: 0.9, rand: seeded(TREE_SEED + 5), spacing: 0.3 });
  const gold = rings.map(ring => ({ width: brush, points: ring.map(([x, y]) => [x + x0, y + y0]) }));
  const heart = Array.from({ length: 17 }, (_, i) => {
    const t = (i / 16) * 2.2 * Math.PI;
    const r = 1 + 3.2 * (i / 16);
    return [cx + Math.cos(t) * r, cy + 1 + Math.sin(t) * r];
  });
  return [
    { ink: TREE_INKS.gold.hex, strokes: [{ width: 2.6, points: [...points, points[0]].map(p => p.slice()) }, ...gold] },
    { ink: TREE_INKS.pale.hex, strokes: [{ width: 3.4, points: heart }] },
  ];
}

async function buildTree() {
  const { w, h } = GRID;
  const rand = seeded(TREE_SEED);
  const keys = Object.keys(TREE_INKS);
  // Every gap is closed: a speck of bare paper in a flat sky reads as a mistake.
  const { jobs, coverage } = paintScene(treeScene(rand), { w, h, keys, inks: TREE_INKS, rand, phases: 5, fill: { fineOutside: 30, touchUpArea: 6, touchSpeck: { area: 0, line: 0 } } });
  const bots = walk(jobs, w);
  // The star after every tour: the very last marks of the picture, Pip's alone.
  bots[PIP][4].push(...starStrokes());
  const palette = Object.values(TREE_INKS).map(entry => entry.hex);
  const plan = { ...encodePlan('xmas-tree', w, h, bots, palette), slowPhase: 4 };
  const text = moduleText(plan).replace('// Stroke plan only: no photograph or third-party image data is in this file.', '// An original drawing made for Drawesome (TREE_SCENE in scripts/poster/build.mjs).');
  const { XMAS_TREE } = await import('../../src/holiday/pictures.js');
  const result = report(plan, text, HOLIDAY_BUDGET.treeGzip, HOLIDAY_BUDGET.treeRaw, XMAS_TREE);
  if (!result) return;
  say(`  paper still bare after block-in ${percent(coverage[0])}, shapes ${percent(coverage[1])}, details ${percent(coverage[2])}, touch-up ${percent(coverage[3])} (the snowy hill stays paper)`);
  const { scene, lengths, total } = result;
  if (scene.phases.length !== 5 || scene.slowPhase !== 4) problems.push(`xmas-tree: ${scene.phases.length} phases (slowPhase ${scene.slowPhase}), expected 5 with slowPhase 4`);
  if (scene.phases[4].some((list, bot) => bot !== PIP && list.length)) problems.push('xmas-tree: only Pip paints in the star phase');
  holidayChecks('xmas-tree', scene, lengths, total, TREE_INKS, BUDGET.botShare);
  say(`  wrote ${writeOut('src/data/poster/xmasTree.js', text)}`);
}

// ---- the Santa hats ----------------------------------------------------------------
// The Mona Lisa's, in her plan units / 2 (her 336 x 500 grid): sits on her crown,
// tilted with her head. Measured on her render: the top of her hair at y 56, the
// hairline at 150, the brows from 205 and the eye dabs at 233 (plan units).
// No mark (marker width included) comes below plan y 178.
const MONA_HAT = { centre: [339, 142], tilt: -5, rise: 85, trim: { left: 226, right: 452, top: 114, bottom: 160, bow: 9 }, pompom: [496, 118, 23] };
// The whale's, in postcard px / 2 (a 540 x 360 grid over the 1080 x 720 postcard).
// Its trim sits on the whale's head just behind the forehead (the back runs
// from (258, 190) to (352, 173), the eye is at (372, 218)); the tip flops back
// towards the tail and the pompom hangs left of the sun's edge.
const WHALE_HAT = { centre: [305, 178], tilt: -10, scale: 1.18, rise: 68, trim: { left: 256, right: 354, top: 168, bottom: 188, bow: 3 }, pompom: [366, 122, 12] };

// One hat as shapes in grid pixels (plan units / 2). `hat` gives the trim and
// pompom in plan units; the body and the flop are shaped from them.
function hatScene(hat, rand, { lineWidth, foldWidth, outlineInk, fine }) {
  const k = 0.5; // plan units to grid pixels
  const s = hat.scale || 1;
  const turn = rotation(hat.centre, hat.tilt);
  const place = ([x, y]) => turn([hat.centre[0] + (x - hat.centre[0]) * s, hat.centre[1] + (y - hat.centre[1]) * s]).map(v => v * k);
  const { left, right, top, bottom, bow } = hat.trim;
  const width = right - left;
  const height = bottom - top;
  const [px, py, pr] = hat.pompom;
  // The body: from the trim's top up to a rounded crown, the tip flopping right and down.
  const crownX = left + width * 0.42;
  const r = hat.rise / 1.85; // the body's vertical measure (the trim's height on the Mona Lisa)
  const crownY = top - hat.rise;
  const body = [
    ...quadratic([left + width * 0.03, top + r * 0.3], [left + width * 0.08, top - r * 0.9], [crownX - width * 0.13, crownY + r * 0.25], 14),
    ...quadratic([crownX - width * 0.13, crownY + r * 0.25], [crownX + width * 0.02, crownY - r * 0.32], [crownX + width * 0.2, crownY + r * 0.05], 10).slice(1),
    ...quadratic([crownX + width * 0.2, crownY + r * 0.05], [px - pr * 0.6, crownY - r * 0.2], [px - pr * 0.2, py - pr * 0.7], 16).slice(1),
    ...quadratic([px - pr * 0.2, py - pr * 0.7], [px - pr * 1.3, py - pr * 0.1], [px - pr * 1.25, py + pr * 0.1], 6).slice(1),
    ...quadratic([px - pr * 1.25, py + pr * 0.1], [crownX + width * 0.42, crownY + r * 0.9], [right - width * 0.2, top - r * 0.35], 14).slice(1),
    ...quadratic([right - width * 0.2, top - r * 0.35], [right - width * 0.05, top - r * 0.1], [right - width * 0.03, top + r * 0.3], 8).slice(1),
  ];
  const trimEdge = (y, sag) => Array.from({ length: 25 }, (_, i) => {
    const f = i / 24;
    return [left + width * f, y + sag * Math.sin(f * Math.PI)];
  });
  const trimTop = trimEdge(top, bow);
  const trimBottom = trimEdge(bottom, bow);
  const trim = bumpy([...trimTop, ...trimBottom.slice().reverse()], height * 0.09, rand, 9);
  const pompom = bumpy(oval(px, py, pr, pr, 30), pr * 0.12, rand, 7);
  const shapes = [
    { area: body.map(place), ink: 'red' },
    { area: trim.map(place), ink: 'fur' },
    { area: pompom.map(place), ink: 'fur' },
  ];
  // Folds on the underside of the flop.
  const fold = (a, c, b) => ({ line: quadratic(a, c, b, 10).map(place), ink: 'fold', width: foldWidth, phase: 1 });
  shapes.push(fold([crownX + width * 0.16, crownY + r * 0.8], [crownX + width * 0.3, crownY + r * 0.35], [crownX + width * 0.45, crownY + r * 0.3]));
  shapes.push(fold([right - width * 0.3, top - r * 0.2], [right - width * 0.22, top - r * 0.75], [crownX + width * 0.5, crownY + r * 0.95]));
  // The trim's shade along its lower edge and a shade arc on the pompom.
  shapes.push({ line: trimBottom.slice(2, -2).map(([x, y]) => [x, y - height * 0.16]).map(place), ink: 'shade', width: lineWidth * 1.4, phase: 1 });
  shapes.push({ line: oval(px, py, pr * 0.62, pr * 0.62, 12, 0.2, 1.9).map(place), ink: 'shade', width: lineWidth * 1.4, phase: 1 });
  // The outline: round the body (not where the trim covers it), the trim's lower edge, the pompom.
  const above = body.filter(([, y]) => y < top + height * 0.05);
  shapes.push({ line: above.map(place), ink: outlineInk, width: lineWidth, phase: 2 });
  shapes.push({ line: bumpy(trimBottom, height * 0.06, rand, 9).map(place), ink: outlineInk, width: lineWidth, phase: 2 });
  shapes.push({ line: [...pompom, pompom[0]].map(place), ink: outlineInk, width: lineWidth, phase: 2, raw: !fine });
  return shapes;
}

// The red body (pass 0 to 2 into hat phase 0), the fur (into phase 1), the folds and shade (phase 1), the outline (phase 2).
function paintHat(shapes, { w, h, rand, markers, minArea }) {
  const keys = Object.keys(HAT_INKS);
  const fill = { markers, minArea, fineOutside: 0, touchUpArea: 6, touchSpeck: { area: 0, line: 0 } };
  const furKeys = new Set(['fur']);
  const redShapes = shapes.map(shape => (shape.area && furKeys.has(shape.ink) ? { ...shape, ink: null } : shape)).filter(shape => !shape.line);
  const furShapes = shapes.filter(shape => shape.area).map(shape => (furKeys.has(shape.ink) ? shape : { ...shape, ink: null }));
  const jobs = BOTS.map(() => [[], [], []]);
  const red = paintScene(redShapes, { w, h, keys, inks: HAT_INKS, rand, phases: 3, passPhase: () => 0, fill });
  const fur = paintScene([...furShapes, ...shapes.filter(shape => shape.line)], { w, h, keys, inks: HAT_INKS, rand, phases: 3, passPhase: () => 1, fill });
  for (const painted of [red, fur]) painted.jobs.forEach((phases, bot) => phases.forEach((list, phase) => jobs[bot][phase].push(...list)));
  return walk(jobs, w);
}

async function buildHats() {
  const palette = Object.values(HAT_INKS).map(entry => entry.hex);
  // The Mona Lisa's hat, on her grid.
  {
    const { w, h } = GRID;
    const rand = seeded(HAT_SEED);
    const shapes = hatScene(MONA_HAT, rand, { lineWidth: 2.4, foldWidth: 2.6, outlineInk: 'outline', fine: true });
    const bots = paintHat(shapes, { w, h, rand, markers: [16, 8, 4.5], minArea: [120, 30, 10] });
    const plan = encodePlan('mona-hat', w, h, bots, palette);
    const text = moduleText(plan).replace('// Stroke plan only: no photograph or third-party image data is in this file.', '// An original drawing made for Drawesome (MONA_HAT in scripts/poster/build.mjs).');
    const { MONA_HAT_SECONDS, mergeHat } = await import('../../src/holiday/pictures.js');
    const mona = (await import(pathToFileURL(join(ROOT, 'src/data/poster/monaLisa.js')).href)).default;
    const result = report(plan, text, HOLIDAY_BUDGET.monaHatGzip, 0, { seconds: 6, finale: 1 });
    if (result) {
      holidayChecks('mona-hat', result.scene, result.lengths, result.total, HAT_INKS, 0);
      // Nothing below plan y 178, marker included.
      let lowest = 0;
      for (const perBot of result.scene.phases) for (const list of perBot) for (const job of list) for (const stroke of job.strokes) for (const [, y] of stroke.points) lowest = Math.max(lowest, y + stroke.width / 2);
      within('mona-hat', 'lowest mark (plan y, marker included)', Math.round(lowest), 178);
      // The round's length, so the portrait keeps its pace: 32 s x merged / plain makespan.
      const entry = POSTER_PICTURES.find(candidate => candidate.id === 'mona-lisa');
      const merged = decodePicture(mergeHat(mona, plan));
      const plain = decodePicture(mona);
      for (const unit of [0.4, 0.55, 0.75]) {
        const a = pictureTimeline(plain, { finale: entry.finale, unit: unit * plain.w }).makespan;
        const b = pictureTimeline(merged, { finale: entry.finale, unit: unit * plain.w }).makespan;
        say(`  Mona Lisa with the hat at unit ${unit} of the paper: ${(entry.seconds * b / a).toFixed(1)} s keeps her pace (pictures.js says ${MONA_HAT_SECONDS} s)`);
      }
      say(`  wrote ${writeOut('src/data/poster/monaHat.js', text)}`);
    }
  }
  // The whale's hat, on a half-size grid over the postcard.
  {
    const w = 540;
    const h = 360;
    const rand = seeded(WHALE_HAT_SEED);
    const shapes = hatScene(WHALE_HAT, rand, { lineWidth: 2.2, foldWidth: 2.2, outlineInk: 'ink', fine: false });
    const bots = paintHat(shapes, { w, h, rand, markers: [9, 5, 3], minArea: [40, 12, 5] });
    const plan = encodePlan('whale-hat', w, h, bots, palette);
    const text = moduleText(plan).replace('// Stroke plan only: no photograph or third-party image data is in this file.', '// An original drawing made for Drawesome (WHALE_HAT in scripts/poster/build.mjs).');
    const result = report(plan, text, HOLIDAY_BUDGET.whaleHatGzip, 0, { seconds: 5, finale: 1 });
    if (result) {
      holidayChecks('whale-hat', result.scene, result.lengths, result.total, HAT_INKS, 0);
      say(`  wrote ${writeOut('src/data/poster/whaleHat.js', text)}`);
    }
  }
}

// ---- main -------------------------------------------------------------------

const [command, which] = args;
const wanted = command === 'all' ? ['mona', 'snail', 'whale', 'tree', 'hats']
  : command === 'mona' || command === 'tree' || command === 'hats' ? [command]
    : command === 'sheet' && SHEETS[which] ? [which]
      : null;
if (!wanted) {
  console.error('usage: node scripts/poster/build.mjs mona [--ref <jpg>] | sheet snail|whale [--library <dir>] | tree | hats | all [--library <dir>]   (add --out <dir> to write elsewhere)');
  process.exit(2);
}
try {
  for (const name of wanted) {
    if (name === 'mona') await buildMona();
    else if (name === 'tree') await buildTree();
    else if (name === 'hats') await buildHats();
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
