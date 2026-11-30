// Draws a poster picture plan (src/data/poster/*.js) to a PNG without a
// browser, to look at what scripts/poster/build.mjs produced: the finished
// picture, a moment part-way through, a contact sheet of the progression, or
// the pen's path.
//
//   node scripts/poster/render.mjs <mona-lisa|snail|whale|xmas-tree> [--at 0.45] [--scale 0.336]
//                                  [--frames] [--trace] [--hat] [--out file.png] [--root <dir>]
//   node scripts/poster/render.mjs whale-hat [--on public/media/family-postcard.webp] [--at 0.5] [--out file.png]
//
//   --at <0..1>    stop the round at that fraction of its painting time (the
//                  phases of a layered picture stay in order). Default: finished.
//   --scale <n>    output pixels per plan unit. Default: the size on a phone
//                  (a paper 226 px wide for the Mona Lisa, 261 px for a sheet).
//   --frames       a contact sheet at 15, 30, 45, 60, 80 and 100%.
//   --trace        the pen's centre lines and a dot where each stroke starts,
//                  for checking the motion: loops and curves, never a scan.
//   --out <file>   where to write. Default: the system's temporary folder.
//   --root <dir>   read the plan and the line art from this folder instead of
//                  the repository (what build.mjs --out wrote).
//   --hat          mona-lisa with the Santa hat painted after her portrait, as in
//                  the Christmas season (docs/specs/holiday.md 4).
//   whale-hat      the Jam Pass postcard's Santa hat on the postcard (--on), at
//                  1080 x 720 and at the phone size (339 px wide), side by side.
//
// It writes an SVG (paper, print shadow, one round-capped line per stroke
// clipped to the paper, keyline) and rasterises it with sharp; a coloring
// page's line art is laid on top, as on the poster. The time model is the
// poster's own (scripts/poster/raster.mjs, pictureTimeline), with the four
// bots painting nothing but the picture.

import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

import { POSTER_PICTURES } from '../../src/data/posterPictures.js';
import { MONA_HAT_SECONDS, XMAS_TREE, mergeHat } from '../../src/holiday/pictures.js';
import { decodePicture } from '../../src/utils/posterPlan.js';
import { pictureTimeline } from './raster.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const COVER = '#edf15a'; // the homepage cover colour the paper sits on
const INK = '#181916';
const PAPER = '#fffdf6';
const FRAMES = [0.15, 0.3, 0.45, 0.6, 0.8, 1];
const PHONE = { painting: 226, sheet: 261 }; // paper width in CSS px at a 390 px viewport

const fixed = value => Number(value.toFixed(2));
const pointList = points => points.map(([x, y]) => `${fixed(x)},${fixed(y)}`).join(' ');

// The part of a timed stroke that is drawn by `cut` on the cost clock.
function drawnBy(stroke, cut) {
  if (stroke.times[0] >= cut) return null;
  const points = [stroke.points[0]];
  for (let i = 1; i < stroke.points.length; i += 1) {
    if (stroke.times[i] <= cut) { points.push(stroke.points[i]); continue; }
    const t = (cut - stroke.times[i - 1]) / (stroke.times[i] - stroke.times[i - 1]);
    const a = stroke.points[i - 1];
    const b = stroke.points[i];
    points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    break;
  }
  return points;
}

// One picture at one moment, as a PNG buffer.
//   scene     decodePicture(plan)
//   timeline  pictureTimeline(scene, ...)
//   at        fraction of the painting time, 0..1
//   scale     output pixels per plan unit
//   art       the line-art image (a file or a buffer) for a coloring page
//   trace     overlay the pen's path
export async function renderPicture(scene, timeline, { at = 1, scale = 0.336, art = null, trace = false } = {}) {
  const cut = at >= 1 ? Infinity : timeline.makespan * at;
  const marks = [];
  const traces = [];
  for (const stroke of timeline.strokes) {
    const points = drawnBy(stroke, cut);
    if (!points) continue;
    // The poster never draws a marker thinner than 1.4 px.
    const width = Math.max(1.4 / scale, stroke.width);
    marks.push(`<polyline points="${pointList(points)}" stroke="${stroke.color}" stroke-width="${fixed(width)}"/>`);
    if (trace) {
      traces.push(`<polyline points="${pointList(points)}" stroke="#000" stroke-width="${fixed(1.1 / scale)}" opacity="0.7"/>`
        + `<circle cx="${fixed(points[0][0])}" cy="${fixed(points[0][1])}" r="${fixed(2.6 / scale)}" fill="#fff" stroke="#000" stroke-width="${fixed(0.9 / scale)}"/>`);
    }
  }
  const { w, h } = scene;
  const margin = 14 / scale;
  const shadow = 6 / scale;
  const keyline = Math.max(1.5, w * scale * 0.006) / scale;
  const width = Math.round((w + margin * 2) * scale);
  const height = Math.round((h + margin * 2) * scale);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${-margin} ${-margin} ${w + margin * 2} ${h + margin * 2}">
<rect x="${-margin}" y="${-margin}" width="${w + margin * 2}" height="${h + margin * 2}" fill="${COVER}"/>
<rect x="${shadow}" y="${shadow}" width="${w}" height="${h}" fill="${INK}"/>
<clipPath id="paper"><rect x="0" y="0" width="${w}" height="${h}"/></clipPath>
<rect x="0" y="0" width="${w}" height="${h}" fill="${PAPER}"/>
<g clip-path="url(#paper)" fill="none" stroke-linecap="round" stroke-linejoin="round">
${marks.join('\n')}
${traces.join('\n')}
</g>
<rect x="0" y="0" width="${w}" height="${h}" fill="none" stroke="${INK}" stroke-width="${fixed(keyline)}"/>
</svg>`;
  let image = sharp(Buffer.from(svg));
  if (art) {
    const lines = await sharp(art).resize(Math.round(w * scale), Math.round(h * scale), { fit: 'fill' }).png().toBuffer();
    image = image.composite([{ input: lines, left: Math.round(margin * scale), top: Math.round(margin * scale) }]);
  }
  return image.png().toBuffer();
}

async function main() {
  const args = process.argv.slice(2);
  const option = (name, fallback) => {
    const index = args.indexOf(name);
    return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
  };
  const root = resolve(option('--root', ROOT));
  const planOf = async name => (await import(pathToFileURL(join(root, 'src/data/poster', `${name}.js`)).href)).default;
  if (args[0] === 'whale-hat') { await whaleHat(planOf, option); return; }
  const hat = args.includes('--hat');
  let entry = [...POSTER_PICTURES, XMAS_TREE].find(candidate => candidate.id === args[0]);
  if (!entry) {
    console.error(`usage: node scripts/poster/render.mjs <${[...POSTER_PICTURES, XMAS_TREE].map(candidate => candidate.id).join('|')}|whale-hat> [--at 0.45] [--scale 0.336] [--frames] [--trace] [--hat] [--out file.png] [--root <dir>]`);
    process.exit(2);
  }
  const moduleName = { 'mona-lisa': 'monaLisa', 'xmas-tree': 'xmasTree' }[entry.id] || entry.id;
  let plan = await planOf(moduleName);
  if (hat && entry.id === 'mona-lisa') {
    plan = mergeHat(plan, await planOf('monaHat'));
    entry = { ...entry, seconds: MONA_HAT_SECONDS };
  }
  const scene = decodePicture(plan);
  const timeline = pictureTimeline(scene, { finale: entry.finale });
  const scale = Number(option('--scale', PHONE[entry.kind] / scene.w));
  const art = entry.art ? join(root, 'public', entry.art) : null;
  const trace = args.includes('--trace');
  const frames = args.includes('--frames');
  const at = Number(option('--at', 1));
  const out = resolve(option('--out', join(tmpdir(), `poster-${entry.id}${hat ? '-hat' : ''}${frames ? '-frames' : ''}${trace ? '-trace' : ''}.png`)));

  if (frames) {
    const tiles = [];
    for (const fraction of FRAMES) tiles.push(await renderPicture(scene, timeline, { at: fraction, scale, art, trace }));
    const { width, height } = await sharp(tiles[0]).metadata();
    await sharp({ create: { width: width * tiles.length, height, channels: 3, background: COVER } })
      .composite(tiles.map((input, index) => ({ input, left: index * width, top: 0 }))).png().toFile(out);
  } else {
    await sharp(await renderPicture(scene, timeline, { at, scale, art, trace })).toFile(out);
  }
  const seconds = value => ((value / timeline.makespan) * entry.seconds).toFixed(1);
  console.log(`${entry.id}: ${timeline.strokes.length} strokes; phases end at ${timeline.barriers.map(seconds).join(', ')} s of ${entry.seconds} s`);
  console.log(out);
}

// The whale's hat over the postcard: the full 1080 x 720 card and the phone
// size (339 px wide) side by side, stopped at --at of the hat's own strokes.
async function whaleHat(planOf, option) {
  const scene = decodePicture(await planOf('whaleHat'));
  const timeline = pictureTimeline(scene, { finale: 1 });
  const postcard = resolve(option('--on', join(ROOT, 'public/media/family-postcard.webp')));
  const at = Number(option('--at', 1));
  const cut = at >= 1 ? Infinity : timeline.makespan * at;
  const marks = [];
  for (const stroke of timeline.strokes) {
    const points = drawnBy(stroke, cut);
    if (points) marks.push(`<polyline points="${pointList(points)}" stroke="${stroke.color}" stroke-width="${fixed(stroke.width)}"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="720" viewBox="0 0 1080 720"><g fill="none" stroke-linecap="round" stroke-linejoin="round">${marks.join('')}</g></svg>`;
  const full = await sharp(postcard).resize(1080, 720, { fit: 'fill' }).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
  const phone = await sharp(full).resize(339, 226).png().toBuffer();
  const out = resolve(option('--out', join(tmpdir(), 'poster-whale-hat.png')));
  await sharp({ create: { width: 1080 + 20 + 339, height: 720, channels: 3, background: COVER } })
    .composite([{ input: full, left: 0, top: 0 }, { input: phone, left: 1100, top: 0 }]).png().toFile(out);
  console.log(`whale-hat: ${timeline.strokes.length} strokes`);
  console.log(out);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
