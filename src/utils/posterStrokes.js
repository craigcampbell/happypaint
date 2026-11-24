// Pure geometry for the homepage poster: how a marker colours a shape in.
//
// Every fill is a set of loops that follow the outline of the shape and work
// inward, the way a hand outlines something and then spirals to the middle.
// There is no back-and-forth scan fill anywhere in this file, on purpose.
//
// Shared by the browser (letter fills in JamPoster.jsx) and by the offline
// generator (scripts/poster/). Plain ESM: no DOM and no Node globals.
// Everything works on small rasters. A `mask` is a Uint8Array of w * h with
// 1 = inside; points are [x, y] in pixel-centre coordinates.

// Small seeded generator (mulberry32), so every plan can be replayed.
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- distance field ---------------------------------------------------------

// Exact Euclidean distance from every inside pixel to the nearest outside pixel
// centre, minus 0.5, so the edge of the region is level 0. Outside pixels are
// 0 and the grid edge counts as outside. Two passes of 1-D lower envelopes
// (Felzenszwalb and Huttenlocher).
export function distanceField(mask, w, h) {
  const FAR = 1e12;
  const W = w + 2;
  const H = h + 2;
  const size = Math.max(W, H);
  const f = new Float64Array(size);
  const d = new Float64Array(size);
  const v = new Int32Array(size);
  const z = new Float64Array(size + 1);
  const envelope = (length) => {
    let k = 0;
    v[0] = 0;
    z[0] = -FAR;
    z[1] = FAR;
    for (let q = 1; q < length; q += 1) {
      let s = 0;
      for (;;) {
        const p = v[k];
        s = ((f[q] + q * q) - (f[p] + p * p)) / (2 * q - 2 * p);
        if (s <= z[k] && k > 0) k -= 1;
        else break;
      }
      k += 1;
      v[k] = q;
      z[k] = s;
      z[k + 1] = FAR;
    }
    k = 0;
    for (let q = 0; q < length; q += 1) {
      while (z[k + 1] < q) k += 1;
      const p = v[k];
      d[q] = (q - p) * (q - p) + f[p];
    }
  };
  // The grid is padded by one outside pixel on every side.
  const grid = new Float64Array(W * H);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (mask[y * w + x]) grid[(y + 1) * W + x + 1] = FAR;
    }
  }
  for (let x = 0; x < W; x += 1) {
    for (let y = 0; y < H; y += 1) f[y] = grid[y * W + x];
    envelope(H);
    for (let y = 0; y < H; y += 1) grid[y * W + x] = d[y];
  }
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) f[x] = grid[y * W + x];
    envelope(W);
    for (let x = 0; x < W; x += 1) grid[y * W + x] = d[x];
  }
  const field = new Float32Array(w * h);
  let max = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const squared = grid[(y + 1) * W + x + 1];
      const value = squared > 0 ? Math.sqrt(squared) - 0.5 : 0;
      field[y * w + x] = value;
      if (value > max) max = value;
    }
  }
  return { field, max };
}

// ---- iso-contours -----------------------------------------------------------

// Scratch space for isoLoops, kept between calls (a letter fill traces a dozen
// levels on the same small grid) and left clean by every call: one slot per
// grid edge.
const edges = { size: 0, linkA: null, linkB: null, px: null, py: null, state: null };
const edgeSpace = (total) => {
  if (edges.size < total) {
    edges.size = total;
    edges.linkA = new Int32Array(total).fill(-1);
    edges.linkB = new Int32Array(total).fill(-1);
    edges.px = new Float64Array(total);
    edges.py = new Float64Array(total);
    edges.state = new Uint8Array(total); // 0 untouched, 1 has a crossing, 2 already on a loop
  }
  return edges;
};

// Closed loops where the field crosses `level`: marching squares with linear
// interpolation, segments chained into loops. The field counts as 0 outside
// the grid, so every loop closes. Saddle cells are resolved by the cell
// average. Loops under 3 points are dropped.
export function isoLoops(field, w, h, level) {
  const stride = (w + 2) * 2;
  // Every crossing sits on one grid edge, and an edge joins at most two cells.
  const { linkA, linkB, px, py, state } = edgeSpace(stride * (h + 2));
  const order = [];
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : field[y * w + x]);
  const cross = (x0, y0, x1, y1) => {
    // Horizontal edges get even keys, vertical edges odd ones.
    const key = y0 === y1 ? (y0 + 1) * stride + (x0 + 1) * 2 : (y0 + 1) * stride + (x0 + 1) * 2 + 1;
    if (!state[key]) {
      state[key] = 1;
      order.push(key);
      const a = at(x0, y0);
      const b = at(x1, y1);
      const t = (level - a) / (b - a || 1e-9);
      px[key] = x0 + (x1 - x0) * t;
      py[key] = y0 + (y1 - y0) * t;
    }
    return key;
  };
  const attach = (from, to) => {
    if (linkA[from] < 0) linkA[from] = to;
    else linkB[from] = to;
  };
  const link = (a, b) => { attach(a, b); attach(b, a); };
  for (let y = -1; y < h; y += 1) {
    // Corners of the cell at (x, y): a top left, b top right, c bottom right,
    // d bottom left. Walking right, this cell's left side is the last one's right.
    const upper = y >= 0 ? y * w : -1;
    const lower = y + 1 < h ? (y + 1) * w : -1;
    let b = 0;
    let c = 0;
    for (let x = -1; x < w; x += 1) {
      const a = b;
      const d = c;
      const inside = x + 1 < w;
      b = inside && upper >= 0 ? field[upper + x + 1] : 0;
      c = inside && lower >= 0 ? field[lower + x + 1] : 0;
      const code = (a > level ? 1 : 0) | (b > level ? 2 : 0) | (c > level ? 4 : 0) | (d > level ? 8 : 0);
      if (code === 0 || code === 15) continue;
      // Edges of this cell: top, right, bottom, left (each always x0 <= x1, y0 <= y1).
      switch (code) {
        case 1: case 14: link(cross(x, y, x, y + 1), cross(x, y, x + 1, y)); break;
        case 2: case 13: link(cross(x, y, x + 1, y), cross(x + 1, y, x + 1, y + 1)); break;
        case 4: case 11: link(cross(x + 1, y, x + 1, y + 1), cross(x, y + 1, x + 1, y + 1)); break;
        case 8: case 7: link(cross(x, y + 1, x + 1, y + 1), cross(x, y, x, y + 1)); break;
        case 3: case 12: link(cross(x, y, x, y + 1), cross(x + 1, y, x + 1, y + 1)); break;
        case 6: case 9: link(cross(x, y, x + 1, y), cross(x, y + 1, x + 1, y + 1)); break;
        default: {
          const centre = (a + b + c + d) / 4 > level;
          if ((code === 5) === centre) {
            link(cross(x, y, x, y + 1), cross(x, y + 1, x + 1, y + 1));
            link(cross(x, y, x + 1, y), cross(x + 1, y, x + 1, y + 1));
          } else {
            link(cross(x, y, x, y + 1), cross(x, y, x + 1, y));
            link(cross(x + 1, y, x + 1, y + 1), cross(x, y + 1, x + 1, y + 1));
          }
        }
      }
    }
  }
  const loops = [];
  for (const start of order) {
    if (state[start] === 2) continue;
    const loop = [];
    let key = start;
    while (key >= 0 && state[key] !== 2) {
      state[key] = 2;
      loop.push([px[key], py[key]]);
      const a = linkA[key];
      const b = linkB[key];
      key = a >= 0 && state[a] !== 2 ? a : (b >= 0 && state[b] !== 2 ? b : -1);
    }
    if (loop.length >= 3) loops.push(loop);
  }
  // Leave the scratch space clean for the next call.
  for (const key of order) {
    state[key] = 0;
    linkA[key] = -1;
    linkB[key] = -1;
  }
  return loops;
}

// ---- polyline helpers -------------------------------------------------------

const gap = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

export function pathLength(points, closed = false) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) total += gap(points[i - 1], points[i]);
  if (closed && points.length > 1) total += gap(points[points.length - 1], points[0]);
  return total;
}

// Evenly spaced points along a path. A closed loop comes back without a
// repeated first point and with at least 6 points.
export function resample(points, spacing, closed = false) {
  if (!points.length) return [];
  const source = closed ? [...points, points[0]] : points;
  const total = pathLength(source);
  const count = Math.max(closed ? 6 : 1, Math.round(total / Math.max(1e-6, spacing)));
  const wanted = closed ? count : count + 1;
  if (!(total > 0)) return closed ? Array.from({ length: wanted }, () => points[0].slice()) : [points[0].slice(), points[points.length - 1].slice()];
  const step = total / count;
  const out = [];
  let walked = 0;
  let target = 0;
  for (let i = 1; i < source.length && out.length < wanted; i += 1) {
    const a = source[i - 1];
    const b = source[i];
    const length = gap(a, b);
    while (target <= walked + length + 1e-9 && out.length < wanted) {
      const t = length ? (target - walked) / length : 0;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      target += step;
    }
    walked += length;
  }
  if (!closed && out.length < wanted) out.push(source[source.length - 1].slice());
  return out;
}

// (a + 2b + c) / 4 moving average. Open ends stay where they are.
export function smooth(points, passes = 1, closed = false) {
  let current = points;
  for (let pass = 0; pass < passes; pass += 1) {
    const n = current.length;
    if (n < 3) break;
    const next = new Array(n);
    for (let i = 0; i < n; i += 1) {
      if (!closed && (i === 0 || i === n - 1)) { next[i] = current[i]; continue; }
      const a = current[(i - 1 + n) % n];
      const b = current[i];
      const c = current[(i + 1) % n];
      next[i] = [(a[0] + 2 * b[0] + c[0]) / 4, (a[1] + 2 * b[1] + c[1]) / 4];
    }
    current = next;
  }
  return current;
}

const signedArea = (loop) => {
  let area = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
};

// [index of the loop point nearest to p, its distance]
const nearest = (loop, p) => {
  let best = 0;
  let bestSquared = Infinity;
  for (let i = 0; i < loop.length; i += 1) {
    const dx = loop[i][0] - p[0];
    const dy = loop[i][1] - p[1];
    const squared = dx * dx + dy * dy;
    if (squared < bestSquared) { bestSquared = squared; best = i; }
  }
  return [best, Math.sqrt(bestSquared)];
};

// ---- contour fill -----------------------------------------------------------

// The fill primitive: concentric loops that follow the region's outline,
// outermost first, joined into as few pen-down strokes as possible.
//   brush    marker width, in pixels of the raster
//   step     distance between loops, as a fraction of the brush
//   bleed    how far the marker's edge may pass the region's edge, in pixels
//   spacing  distance between points, as a fraction of the brush
//   rand     seeded 0..1 generator: start point and direction
//   ridge    px by which the region's core is taken to be thicker than the
//            pixel grid says (default 0). Where two laps only just meet
//            along the middle of a straight stem, the grid calls the stem
//            covered, and a hairline of paper shows once the strokes are
//            drawn larger. With 0.75 the marker takes one more lap there.
//   dist     an already computed distanceField(mask, w, h)
// Returns [] when the region is too thin for this marker, otherwise strokes
// (arrays of [x, y]).
//
// The loop levels are built from the region's thickest part, so a thinner part
// can keep a hairline of bare paper along its middle, and with no bleed a sharp
// corner is never reached. That is by design: layeredFill's second marker and
// the generator's later phases close those places with one long stroke.
export function contourFill(mask, w, h, brush, options = {}) {
  const { step = 0.8, bleed = 0, spacing = 0.35, rand = Math.random, maxLoops = 40, ridge = 0 } = options;
  const { field, max } = options.dist || distanceField(mask, w, h);
  const first = Math.max(0.3, brush / 2 - bleed);
  if (max < first) return [];
  const levels = [];
  for (let level = first; level < max && levels.length < maxLoops; level += step * brush) levels.push(level);
  if (!levels.length) return [];
  const last = levels[levels.length - 1];
  // One more lap near the ridge when the core is wider than the last lap reaches.
  if (max + ridge - last > 0.5 * brush) levels.push(Math.max(last + 0.4 * brush, max - 0.3 * brush));

  const clockwise = rand() < 0.5;
  const rings = [];
  levels.forEach((level, depth) => {
    for (const raw of isoLoops(field, w, h, level)) {
      if (depth > 0 && pathLength(raw, true) < 0.6 * brush) {
        // A loop that has collapsed onto the ridge is a dab.
        rings.push({ depth, dab: true, done: false, points: [raw[0], raw[Math.floor(raw.length / 2)]] });
        continue;
      }
      let points = smooth(resample(raw, Math.max(1.2, spacing * brush), true), 1, true);
      if ((signedArea(points) > 0) !== clockwise) points = points.reverse();
      rings.push({ depth, dab: false, done: false, points });
    }
  });
  if (!rings.length) return [];

  const reach = 1.75 * step * brush;
  const strokes = [];
  let current = null;
  let pen = null;
  // Does `child` lie against `ring` (sampled)?
  const nests = (child, ring) => {
    const stride = Math.max(1, Math.floor(child.points.length / 24));
    for (let i = 0; i < child.points.length; i += stride) {
      if (nearest(ring.points, child.points[i])[1] <= reach) return true;
    }
    return false;
  };
  const closest = (depth) => {
    let best = null;
    let bestDistance = Infinity;
    for (const ring of rings) {
      if (ring.done || ring.depth !== depth) continue;
      const distance = pen ? nearest(ring.points, pen)[1] : 0;
      if (distance < bestDistance) { bestDistance = distance; best = ring; }
    }
    return best;
  };
  const emit = (ring) => {
    ring.done = true;
    let points;
    let hop;
    if (ring.dab) {
      points = ring.points.map(point => point.slice());
      hop = pen ? gap(points[0], pen) : Infinity;
    } else {
      const [index, distance] = pen ? nearest(ring.points, pen) : [Math.floor(rand() * ring.points.length), Infinity];
      points = [...ring.points.slice(index), ...ring.points.slice(0, index)];
      points.push(points[0].slice());
      hop = distance;
    }
    if (current && hop <= reach) current.push(...points);
    else { current = points; strokes.push(current); }
    pen = current[current.length - 1];
    // Finish this lobe before moving on: keep stepping inward while a loop
    // one level deeper lies against the one just drawn.
    for (;;) {
      const child = closest(ring.depth + 1);
      if (!child || !nests(child, ring)) break;
      emit(child);
    }
  };
  for (let depth = 0; depth < levels.length; depth += 1) {
    for (let ring = closest(depth); ring; ring = closest(depth)) emit(ring);
  }
  return strokes;
}

// ---- coverage ---------------------------------------------------------------

// Writes `value` into every pixel within width / 2 of the polyline (a round
// marker). Used to simulate what a set of strokes covers.
export function stamp(grid, w, h, points, width, value) {
  const r = width / 2;
  const disc = (cx, cy) => {
    const y0 = Math.max(0, Math.ceil(cy - r));
    const y1 = Math.min(h - 1, Math.floor(cy + r));
    for (let y = y0; y <= y1; y += 1) {
      const half = Math.sqrt(Math.max(0, r * r - (y - cy) * (y - cy)));
      const x0 = Math.max(0, Math.ceil(cx - half));
      const x1 = Math.min(w - 1, Math.floor(cx + half));
      if (x1 >= x0) grid.fill(value, y * w + x0, y * w + x1 + 1);
    }
  };
  if (points.length === 1) disc(points[0][0], points[0][1]);
  const stride = Math.max(0.5, r / 2);
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const steps = Math.max(1, Math.ceil(gap(a, b) / stride));
    for (let s = 0; s <= steps; s += 1) disc(a[0] + ((b[0] - a[0]) * s) / steps, a[1] + ((b[1] - a[1]) * s) / steps);
  }
}

// Cuts each stroke down to the runs of points whose marker disc touches a pixel
// set in `need`. Gaps of up to `bridge` points stay in the run, so the pen does
// not stutter; trailing bridge points are trimmed. Runs shorter than
// `minLength` are dropped, unless `dots` is true (then they become dabs).
export function keepNeeded(strokes, need, w, h, brush, { bridge = 2, minLength = 0.4 * brush, dots = false } = {}) {
  const r = brush / 2;
  const touches = (point) => {
    const cx = point[0];
    const cy = point[1];
    const y0 = Math.max(0, Math.ceil(cy - r));
    const y1 = Math.min(h - 1, Math.floor(cy + r));
    for (let y = y0; y <= y1; y += 1) {
      const half = Math.sqrt(Math.max(0, r * r - (y - cy) * (y - cy)));
      const x0 = Math.max(0, Math.ceil(cx - half));
      const x1 = Math.min(w - 1, Math.floor(cx + half));
      for (let i = y * w + x0, end = y * w + x1; i <= end; i += 1) if (need[i]) return true;
    }
    return false;
  };
  const out = [];
  for (const stroke of strokes) {
    let run = [];
    let bridged = 0;
    const flush = () => {
      while (bridged > 0 && run.length) { run.pop(); bridged -= 1; }
      if (run.length >= 2 && pathLength(run) >= minLength) out.push(run);
      else if (dots && run.length) out.push(run.length === 1 ? [run[0], run[0].slice()] : run);
      run = [];
      bridged = 0;
    };
    for (const point of stroke) {
      if (touches(point)) { run.push(point); bridged = 0; }
      else if (run.length && bridged < bridge) { run.push(point); bridged += 1; }
      else flush();
    }
    flush();
  }
  return out;
}

// Several markers, widest first. The first one fills; each finer one only
// draws where paper still shows, and only as real strokes at least
// `touch.minLength` marker widths long (never dots).
// Returns { strokes: [{ width, points }], bare } with `bare` the fraction of
// the region left uncovered. `options.dist` may carry an already computed
// distanceField(mask, w, h).
export function layeredFill(mask, w, h, brushes, options = {}) {
  const { bridge = 3, minLength = 1 } = options.touch || {};
  const bleed = options.bleed || 0;
  const need = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) if (mask[i]) need[i] = 1;
  const dist = options.dist || distanceField(mask, w, h);
  const strokes = [];
  brushes.forEach((brush, pass) => {
    if (dist.max < Math.max(0.3, brush / 2 - bleed)) return; // too thin for this marker
    let lines = contourFill(mask, w, h, brush, { ...options, dist });
    if (pass > 0) lines = keepNeeded(lines, need, w, h, brush, { bridge, minLength: minLength * brush, dots: false });
    for (const points of lines) {
      stamp(need, w, h, points, brush, 0);
      strokes.push({ width: brush, points });
    }
  });
  let area = 0;
  let bare = 0;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i]) area += 1;
    if (need[i]) bare += 1;
  }
  return { strokes, bare: area ? bare / area : 0 };
}

// ---- helpers for letters ----------------------------------------------------

// Keeps the parts of each { width, points } stroke with y0 <= y <= y1, cutting
// exactly at the band's edge. Either limit may be infinite.
export function clipBand(strokes, y0, y1) {
  const out = [];
  for (const stroke of strokes) {
    const { points } = stroke;
    if (!points.length) continue;
    if (!(pathLength(points) > 0)) {
      // A dab: all of it or none of it.
      if (points[0][1] >= y0 && points[0][1] <= y1) out.push({ ...stroke, points: points.map(point => point.slice()) });
      continue;
    }
    let run = null;
    const flush = () => {
      if (run && pathLength(run) > 1e-9) out.push({ ...stroke, points: run });
      run = null;
    };
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1];
      const b = points[i];
      const dy = b[1] - a[1];
      let t0 = 0;
      let t1 = 1;
      if (dy === 0) {
        if (a[1] < y0 || a[1] > y1) { flush(); continue; }
      } else {
        const ta = (y0 - a[1]) / dy;
        const tb = (y1 - a[1]) / dy;
        t0 = Math.max(0, Math.min(ta, tb));
        t1 = Math.min(1, Math.max(ta, tb));
        if (t0 > t1) { flush(); continue; }
      }
      // A cut point sits exactly on the edge it crosses.
      const enter = t0 > 0 ? [a[0] + (b[0] - a[0]) * t0, dy > 0 ? y0 : y1] : a;
      const leave = t1 < 1 ? [a[0] + (b[0] - a[0]) * t1, dy > 0 ? y1 : y0] : b;
      if (t0 > 0 || !run) { flush(); run = [enter.slice()]; }
      run.push(leave.slice());
      if (t1 < 1) flush();
    }
    flush();
  }
  return out;
}

// Fallback letter fill for when the glyph's shape cannot be read back from a
// canvas: one stroke of rounded-rectangle loops, from brush / 2 inside the
// rectangle inward in steps of 0.8 * brush. `rect` is { x, y, w, h }.
export function boxSpiral(rect, brush, rand = Math.random) {
  const clockwise = rand() < 0.5;
  const start = rand();
  const short = Math.min(rect.w, rect.h);
  const centreX = rect.x + rect.w / 2;
  const centreY = rect.y + rect.h / 2;
  const first = Math.min(brush / 2, short / 2);
  const spacing = Math.max(1.2, 0.35 * brush);
  if (short <= brush * 1.2) {
    // Too thin for a loop: one pass along the middle.
    const along = Math.max(0, Math.max(rect.w, rect.h) / 2 - first);
    const line = resample(rect.w >= rect.h
      ? [[centreX - along, centreY], [centreX + along, centreY]]
      : [[centreX, centreY - along], [centreX, centreY + along]], spacing);
    return clockwise ? line : line.reverse();
  }
  const insets = [];
  for (let inset = first; inset < short / 2 - 0.1 * brush; inset += 0.8 * brush) insets.push(inset);
  const reached = insets[insets.length - 1];
  if (short / 2 - reached > 0.5 * brush) insets.push(short / 2 - 0.3 * brush);
  const points = [];
  insets.forEach((inset, depth) => {
    const x0 = rect.x + inset;
    const y0 = rect.y + inset;
    const x1 = rect.x + rect.w - inset;
    const y1 = rect.y + rect.h - inset;
    const r = Math.min(0.5 * brush, (x1 - x0) / 2, (y1 - y0) / 2);
    const corner = (cx, cy, from) => Array.from({ length: 5 }, (_, i) => {
      const angle = from + (i / 4) * (Math.PI / 2);
      return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r];
    });
    // Clockwise on screen (y grows downward): top right, bottom right, bottom left, top left.
    let loop = resample([
      ...corner(x1 - r, y0 + r, -Math.PI / 2),
      ...corner(x1 - r, y1 - r, 0),
      ...corner(x0 + r, y1 - r, Math.PI / 2),
      ...corner(x0 + r, y0 + r, Math.PI),
    ], spacing, true);
    if (!clockwise) loop = loop.reverse();
    const index = depth === 0 ? Math.floor(start * loop.length) : nearest(loop, points[points.length - 1])[0];
    for (let i = 0; i <= loop.length; i += 1) points.push(loop[(index + i) % loop.length].slice());
  });
  return points;
}
