// Raster helpers that only the offline poster generator (scripts/poster/) and
// the tests need. They are kept out of src/ so they are never shipped to
// visitors. The shared geometry lives in src/utils/posterStrokes.js and the
// cost model in src/utils/posterPlan.js; this file imports from them, never the
// other way round.

import { PEN_LIFT, jobSegments, schedulePainters } from '../../src/utils/posterPlan.js';

export * from '../../src/utils/posterStrokes.js';

// 4-connected components of equal value. `skip(value)` leaves pixels out.
// Returns { labels, regions }: regions[i] = { id, value, area, x0, y0, x1, y1 }
// and labels holds id + 1 (0 = skipped).
export function components(values, w, h, skip = () => false) {
  const labels = new Int32Array(w * h);
  const stack = new Int32Array(w * h);
  const regions = [];
  for (let start = 0; start < w * h; start += 1) {
    if (labels[start] || skip(values[start])) continue;
    const value = values[start];
    const region = { id: regions.length, value, area: 0, x0: w, y0: h, x1: 0, y1: 0 };
    const mark = region.id + 1;
    regions.push(region);
    let top = 0;
    stack[top++] = start;
    labels[start] = mark;
    while (top) {
      const i = stack[--top];
      const x = i % w;
      const y = (i - x) / w;
      region.area += 1;
      if (x < region.x0) region.x0 = x;
      if (x > region.x1) region.x1 = x;
      if (y < region.y0) region.y0 = y;
      if (y > region.y1) region.y1 = y;
      if (x > 0 && !labels[i - 1] && values[i - 1] === value) { labels[i - 1] = mark; stack[top++] = i - 1; }
      if (x < w - 1 && !labels[i + 1] && values[i + 1] === value) { labels[i + 1] = mark; stack[top++] = i + 1; }
      if (y > 0 && !labels[i - w] && values[i - w] === value) { labels[i - w] = mark; stack[top++] = i - w; }
      if (y < h - 1 && !labels[i + w] && values[i + w] === value) { labels[i + w] = mark; stack[top++] = i + w; }
    }
  }
  return { labels, regions };
}

// Crops one labelled region into its own mask with `pad` empty pixels around
// it. A pixel (x, y) of the crop is (x + ox, y + oy) of the source grid; ox and
// oy can be negative when the region touches the source's edge.
export function regionMask(labels, w, region, pad = 2) {
  const mw = region.x1 - region.x0 + 1 + pad * 2;
  const mh = region.y1 - region.y0 + 1 + pad * 2;
  const mask = new Uint8Array(mw * mh);
  for (let y = region.y0; y <= region.y1; y += 1) {
    for (let x = region.x0; x <= region.x1; x += 1) {
      if (labels[y * w + x] === region.id + 1) mask[(y - region.y0 + pad) * mw + (x - region.x0 + pad)] = 1;
    }
  }
  return { mask, w: mw, h: mh, ox: region.x0 - pad, oy: region.y0 - pad };
}

// A long region coloured with loops turns into long sideways passes, so it is
// cut into roundish patches first. If the bounding box is at least 8 brushes
// long and long / short >= ratio, the mask is cut into
// max(2, round(long / short / target)) patches across its long axis. Cut k sits
// at fraction (k + jitter) / parts and leans by a seeded slope; patches overlap
// by `overlap` pixels so no seam is left. Otherwise returns [mask].
// Every returned mask has the size of the input.
export function splitLong(mask, w, h, { brush, rand = Math.random, ratio = 2.2, target = 1.5, overlap = brush / 2 } = {}) {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let i = 0; i < w * h; i += 1) {
    if (!mask[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (x1 < 0) return [];
  const boxW = x1 - x0 + 1;
  const boxH = y1 - y0 + 1;
  const wide = boxW >= boxH;
  const long = wide ? boxW : boxH;
  const short = wide ? boxH : boxW;
  if (long < 8 * brush || long / short < ratio) return [mask];
  const parts = Math.max(2, Math.round(long / short / target));
  const cuts = [];
  for (let k = 1; k < parts; k += 1) {
    cuts.push({ at: (wide ? x0 : y0) + long * ((k + (rand() - 0.5) * 0.3) / parts), slope: (rand() - 0.5) * 0.7 });
  }
  const middle = wide ? (y0 + y1) / 2 : (x0 + x1) / 2;
  const out = Array.from({ length: parts }, () => new Uint8Array(w * h));
  for (let i = 0; i < w * h; i += 1) {
    if (!mask[i]) continue;
    const x = i % w;
    const y = (i - x) / w;
    const along = wide ? x : y;
    const across = (wide ? y : x) - middle;
    for (let k = 0; k < parts; k += 1) {
      const low = k === 0 ? -Infinity : cuts[k - 1].at + cuts[k - 1].slope * across - overlap;
      const high = k === parts - 1 ? Infinity : cuts[k].at + cuts[k].slope * across + overlap;
      if (along >= low && along <= high) out[k][i] = 1;
    }
  }
  return out;
}

// Zhang-Suen thinning to a one-pixel skeleton.
export function thin(mask, w, h) {
  const image = Uint8Array.from(mask, value => (value ? 1 : 0));
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : image[y * w + x]);
  let changed = true;
  while (changed) {
    changed = false;
    for (let phase = 0; phase < 2; phase += 1) {
      const remove = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          if (!image[y * w + x]) continue;
          const p2 = at(x, y - 1);
          const p3 = at(x + 1, y - 1);
          const p4 = at(x + 1, y);
          const p5 = at(x + 1, y + 1);
          const p6 = at(x, y + 1);
          const p7 = at(x - 1, y + 1);
          const p8 = at(x - 1, y);
          const p9 = at(x - 1, y - 1);
          const count = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (count < 2 || count > 6) continue;
          const ring = [p2, p3, p4, p5, p6, p7, p8, p9, p2];
          let turns = 0;
          for (let i = 0; i < 8; i += 1) if (!ring[i] && ring[i + 1]) turns += 1;
          if (turns !== 1) continue;
          if (phase === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
          remove.push(y * w + x);
        }
      }
      if (remove.length) changed = true;
      for (const i of remove) image[i] = 0;
    }
  }
  return image;
}

// Walks a one-pixel skeleton into paths of [x, y] pixels: from end points
// first, then whatever is left (closed rings). 4-connected steps are preferred
// so a diagonal does not fork. Paths with fewer than `minLength` pixels are
// dropped.
export function tracePaths(skeleton, w, h, minLength = 3) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : skeleton[y * w + x]);
  const neighbours = (x, y) => {
    const out = [];
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && at(x + dx, y + dy)) out.push([x + dx, y + dy]);
    }
    return out;
  };
  const seen = new Uint8Array(w * h);
  const walk = (startX, startY) => {
    const path = [[startX, startY]];
    seen[startY * w + startX] = 1;
    let x = startX;
    let y = startY;
    for (;;) {
      const open = neighbours(x, y).filter(([nx, ny]) => !seen[ny * w + nx]);
      if (!open.length) break;
      const here = [x, y];
      open.sort((a, b) => (Math.abs(a[0] - here[0]) + Math.abs(a[1] - here[1])) - (Math.abs(b[0] - here[0]) + Math.abs(b[1] - here[1])));
      [x, y] = open[0];
      seen[y * w + x] = 1;
      path.push([x, y]);
    }
    return path;
  };
  const paths = [];
  for (let pass = 0; pass < 2; pass += 1) {
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (!skeleton[y * w + x] || seen[y * w + x]) continue;
        if (pass === 0 && neighbours(x, y).length !== 1) continue;
        const path = walk(x, y);
        if (path.length >= minLength) paths.push(path);
      }
    }
  }
  return paths;
}

// The regression guard for the motion rule: counts raster-scan triples in one
// pen-down stroke. For each axis the stroke is split into runs of consecutive
// segments within about 20 degrees of that axis and with the same sign, at
// least minRun * width long. A triple is three consecutive runs that alternate
// direction while their mean cross-axis positions step the same way, by at
// most maxStep * width each time. A zigzag fill scores; concentric loops do
// not, because their cross-axis steps alternate sign.
export function scanTriples(points, width, { minRun = 3, maxStep = 1.2 } = {}) {
  let found = 0;
  for (const axis of [0, 1]) {
    const other = 1 - axis;
    const runs = [];
    let run = null;
    const close = () => {
      if (run && run.length >= minRun * width) runs.push({ sign: run.sign, at: run.sum / run.length });
      run = null;
    };
    for (let i = 1; i < points.length; i += 1) {
      const d = points[i][axis] - points[i - 1][axis];
      const o = points[i][other] - points[i - 1][other];
      const along = Math.abs(d) > 2.75 * Math.abs(o) && Math.abs(d) > 1e-6;
      const sign = Math.sign(d);
      const middle = (points[i][other] + points[i - 1][other]) / 2;
      if (along && run && run.sign === sign) {
        run.length += Math.abs(d);
        run.sum += middle * Math.abs(d);
      } else {
        close();
        if (along) run = { sign, length: Math.abs(d), sum: middle * Math.abs(d) };
      }
    }
    close();
    for (let i = 2; i < runs.length; i += 1) {
      const first = runs[i - 1].at - runs[i - 2].at;
      const second = runs[i].at - runs[i - 1].at;
      if (runs[i - 2].sign !== runs[i - 1].sign && runs[i - 1].sign !== runs[i].sign
        && Math.sign(first) === Math.sign(second)
        && Math.abs(first) > 0.05 * width
        && Math.abs(first) <= maxStep * width && Math.abs(second) <= maxStep * width) found += 1;
    }
  }
  return found;
}

// sRGB (0..255) to CIE Lab, D65 white.
export function rgbToLab(r, g, b) {
  const linear = (value) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const R = linear(r);
  const G = linear(g);
  const B = linear(b);
  const X = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047;
  const Y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B;
  const Z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
  const f = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}

// A picture round in time, when the four bots paint nothing but the picture:
// who draws which stroke when, priced with the poster's own cost model
// (posterPlan.js) in plan units. The generator's budget report, the tests and
// render.mjs all read the picture's timing from here.
//   scene   decodePicture(plan)
//   finale  the manifest's slow-down of the last phase of a layered picture
//           (of the plan's slowPhase when it has one)
//   unit    the page headline's mean type size in plan units; it decides when
//           a hop is long enough to earn a pause. On a phone and on a desktop
//           stage it comes to about half the paper's width.
// Returns { strokes, barriers, makespan, busy }.
//   strokes         every pen-down, earliest first: { bot, phase, color, width,
//                   points, times } with times[i] the cost clock at points[i]
//   barriers        the cost clock at the end of every phase
//   busy[bot][p]    { cost, strokes }: what that painter spends on its own jobs
//                   in phase p (travel to them included, waiting excluded) and
//                   how often it puts its pen down
// On the real poster the letters of the message line are coloured in the
// waiting time and after the picture, so a real round is a little longer.
export function pictureTimeline(scene, { finale = 1, unit = 0.55 * scene.w } = {}) {
  const last = scene.slowPhase ?? scene.phases.length - 1;
  const phaseOf = new Map();
  const phases = scene.phases.map((perBot, p) => perBot.map(jobs => jobs.map((job) => {
    const made = { layer: 'fill', color: job.ink, strokes: job.strokes, bulge: 0.5, pause: 0.5, picture: true, lift: PEN_LIFT * scene.w };
    if (last > 0 && p === last && finale > 1) made.slow = finale;
    phaseOf.set(made, p);
    return made;
  })));
  const starts = [0, 1, 2, 3].map(bot => [scene.w * (0.15 + 0.23 * bot), -40]);
  const parks = [0, 1, 2, 3].map(bot => [scene.w * (0.12 + 0.25 * bot), scene.h + 0.1 * scene.w]);
  const { lists, barriers, makespan } = schedulePainters({ phases, fillers: [], starts, parks, unit });
  const strokes = [];
  const busy = lists.map(() => scene.phases.map(() => ({ cost: 0, strokes: 0 })));
  lists.forEach((items, bot) => {
    let at = starts[bot];
    let clock = 0;
    for (const item of items) {
      if (item.park) at = item.park;
      else if (item.wait !== undefined) clock = barriers[item.phase];
      if (!item.job) continue;
      const phase = phaseOf.get(item.job);
      let open = null;
      for (const segment of jobSegments(at, item.job, unit)) {
        if (!segment.draw) open = null;
        else {
          if (!open) {
            open = { bot, phase, color: segment.color, width: segment.width, points: [segment.from], times: [clock] };
            strokes.push(open);
            busy[bot][phase].strokes += 1;
          }
          open.points.push(segment.to);
          open.times.push(clock + segment.cost);
        }
        clock += segment.cost;
        busy[bot][phase].cost += segment.cost;
      }
      // The scheduler leaves the pen on the job's last point.
      for (const stroke of item.job.strokes) if (stroke.points.length) at = stroke.points[stroke.points.length - 1];
    }
  });
  strokes.sort((a, b) => (a.times[0] - b.times[0]) || (a.bot - b.bot));
  return { strokes, barriers, makespan, busy };
}

// The most pen-downs a second any painter makes in any phase when the picture
// is painted in `seconds`: its strokes in that phase over the time it is busy
// there. A painter that is busy for under a second cannot put its pen down
// more often in a second than it has strokes, so that second is the floor.
export function penDownRate(timeline, seconds) {
  const rate = timeline.makespan / seconds; // plan units of cost per second
  let most = 0;
  for (const perPhase of timeline.busy) {
    for (const { cost, strokes } of perPhase) most = Math.max(most, strokes / Math.max(1, cost / rate));
  }
  return most;
}

// The share of a decoded picture's strokes that are shorter than half their
// own marker's width: pen-downs that read as a dot, not as a stroke.
export function shortStrokeShare(scene) {
  let all = 0;
  let short = 0;
  for (const perBot of scene.phases) {
    for (const jobs of perBot) {
      for (const job of jobs) {
        for (const stroke of job.strokes) {
          all += 1;
          let length = 0;
          for (let i = 1; i < stroke.points.length; i += 1) length += Math.hypot(stroke.points[i][0] - stroke.points[i - 1][0], stroke.points[i][1] - stroke.points[i - 1][1]);
          if (length < stroke.width / 2) short += 1;
        }
      }
    }
  }
  return all ? short / all : 0;
}
