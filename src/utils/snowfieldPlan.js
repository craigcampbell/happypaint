// The bots' snow day on /advent (docs/specs/advent-snow.md): the whole scene as
// data. buildPlan(layout, seed, loop) turns the choreography into strokes that
// are pre-sampled at fixed points (each with its own width), one time-ordered
// list of paint ops, a cursor track per bot and the short-lived fx (balls,
// puffs, swinging baubles, sparkles). Painting is "run every op whose time has
// come", so a live frame, a fast-forward and a seek paint the same pixels.
//
// Pure: no DOM, no Node globals. The only import is ../data/bots.js, which is
// already its own shared chunk on every page.
import { BOTS } from '../data/bots.js';

export const LOOP_S = 60;
export const STILL_T = 48;
export const DEFAULT_SEED = 1225;
// The bots never leave the box: after the wave they walk back to their home spots and
// wait there while the painting fades under fresh snow, then start again (fixer V5, V6).
export const FADE_T = 56.4;
export const FADE_S = 1.6;
export const CLEAR_T = 58.2;
export const BOT_IDS = Object.freeze(['pip', 'fern', 'momo', 'zed']);
export const BUBBLE_WORDS = Object.freeze(['Hee hee!', 'Got me!', 'Oops!', 'Missed me!', 'Brrr!', 'Hey!', 'Whoa!', 'Ta-da!']);
export const INK = Object.freeze({
  snow: '#fffdf7', shadow: 'rgba(110,150,190,.55)', block: '#a9bfd6', pine: '#1f4d3a', pine2: '#2d6b4a', light: '#22b07a',
  needle: '#a4dd3c', trunk: '#6b4a2f', pole: '#4a3b2c', gold: '#e3b23c', goldEdge: '#b8862b', red: '#c8372d', garland: '#4fd4e6', spark: '#cfe3f5',
});
const BOT = Object.fromEntries(BOTS.map((b) => [b.id, b]));

// Stage plans in logical units (origin top-left, y down), spec 3.3. Gathered spots
// keep every name tag on the open snow in front, clear of the trees and forts.
export const LAYOUTS = Object.freeze({
  S: {
    name: 'S', w: 360, h: 156, crest: 116, tagW: { pip: 74, fern: 80, momo: 89, zed: 77 }, tagH: 19, ball: 4.5, throwR: 5.5, puff: 1.35, blockCap: 1.0, rows: [4, 3], star: 6.5, bubbles: 2, treePace: 0.85,
    forts: { pip: { x0: 14, x1: 94, top: 92 }, zed: { x0: 264, x1: 344, top: 92 } },
    trees: [{ cx: 198, base: 118, h: 76, hw: 34, tiers: 3 }, { cx: 128, base: 118, h: 54, hw: 22, tiers: 2 }],
    ornaments: [7, 3],
    spots: { pipThrow: [22, 80], zedThrow: [338, 80], momoFight: [10, 114], fernRest: [150, 108], momoRest: [220, 36], fernWait: [256, 34] },
    gather: { pip: [24, 99], fern: [270, 99], momo: [158, 99], zed: [134, 121] },
    home: { pip: [30, 70], fern: [226, 100], momo: [166, 92], zed: [330, 70] },
  },
  M: {
    name: 'M', w: 760, h: 196, crest: 146, tagW: { pip: 81, fern: 88, momo: 98, zed: 85 }, tagH: 21, ball: 5.5, throwR: 5.5, puff: 1.15, blockCap: 0.9, rows: [5, 4], star: 8, bubbles: 4, treePace: 1.26,
    forts: { pip: { x0: 70, x1: 200, top: 118 }, zed: { x0: 560, x1: 690, top: 118 } },
    trees: [{ cx: 380, base: 148, h: 104, hw: 44, tiers: 4 }, { cx: 262, base: 148, h: 70, hw: 28, tiers: 3 }, { cx: 488, base: 148, h: 84, hw: 34, tiers: 3 }],
    ornaments: [8, 5, 4],
    spots: { pipThrow: [150, 104], zedThrow: [610, 104], momoFight: [80, 140], fernRest: [330, 160], momoRest: [470, 160], fernWait: [520, 40] },
    gather: { pip: [230, 135], fern: [400, 135], momo: [350, 160], zed: [520, 160] },
    home: { pip: [110, 72], fern: [420, 128], momo: [330, 128], zed: [650, 72] },
  },
  L: {
    name: 'L', w: 1040, h: 208, crest: 156, tagW: { pip: 81, fern: 88, momo: 98, zed: 85 }, tagH: 21, ball: 6, throwR: 6, puff: 1.1, blockCap: 0.7, rows: [5, 4, 5], star: 8.5, bubbles: 4, treePace: 1.31,
    forts: { pip: { x0: 120, x1: 290, top: 118 }, zed: { x0: 750, x1: 920, top: 118 } },
    trees: [{ cx: 520, base: 158, h: 114, hw: 48, tiers: 4 }, { cx: 360, base: 158, h: 76, hw: 30, tiers: 3 }, { cx: 660, base: 158, h: 92, hw: 38, tiers: 3 }],
    ornaments: [9, 6, 5],
    spots: { pipThrow: [220, 104], zedThrow: [830, 104], momoFight: [130, 142], fernRest: [450, 170], momoRest: [620, 172], fernWait: [700, 40] },
    gather: { pip: [330, 152], fern: [560, 152], momo: [450, 172], zed: [720, 172] },
    home: { pip: [170, 72], fern: [570, 136], momo: [470, 136], zed: [870, 72] },
  },
});

export const layoutForWidth = (width) => (width >= 900 ? 'L' : width >= 600 ? 'M' : 'S');

// The snow's far edge: a gentle undulation of +-4 units around the crest.
export function crestY(layout, x) {
  return layout.crest + 2.2 * Math.sin(x / 53 + 0.7) + 1.6 * Math.sin(x / 23 + 2.1);
}

// Small seeded generator (mulberry32, as posterStrokes.js; a copy, so this chunk
// never pulls the homepage poster's module into its graph).
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A hash in [0, 1) for (a, b, c): particle directions without any stored state.
export function hash3(a, b, c) {
  let h = Math.imul(a | 0, 374761393) ^ Math.imul(b | 0, 668265263) ^ Math.imul(c | 0, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// Smooth 1-D value noise in [0, 1].
function noise(x, seed) {
  const i = Math.floor(x);
  const f = x - i;
  const u = f * f * (3 - 2 * f);
  return hash3(i, seed, 7) * (1 - u) + hash3(i + 1, seed, 7) * u;
}

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, u) => a + (b - a) * u;
export const smooth = (u) => u * u * (3 - 2 * u);
const dist = (a, b) => { const dx = b[0] - a[0]; const dy = b[1] - a[1]; return Math.sqrt(dx * dx + dy * dy); };

// Points every `spacing` units along a polyline, both ends included.
function resample(path, spacing) {
  const out = [path[0]];
  let since = 0;
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1];
    const b = path[i];
    const seg = dist(a, b);
    if (seg === 0) continue;
    let d = spacing - since;
    while (d <= seg) {
      const u = d / seg;
      out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
      d += spacing;
    }
    since = seg - (d - spacing);
  }
  const last = path[path.length - 1];
  if (dist(out[out.length - 1], last) > spacing * 0.35) out.push(last);
  return out;
}

const closeLoop = (poly) => [...poly, poly[0]];
const scaleAbout = (poly, cx, cy, f) => poly.map(([x, y]) => [cx + (x - cx) * f, cy + (y - cy) * f]);

function roundRect(x0, y0, x1, y1, r) {
  const pts = [];
  const arc = (cx, cy, a0) => { for (let k = 0; k <= 4; k += 1) { const a = a0 + (k / 4) * (Math.PI / 2); pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
  arc(x0 + r, y0 + r, Math.PI);
  arc(x1 - r, y0 + r, -Math.PI / 2);
  arc(x1 - r, y1 - r, 0);
  arc(x0 + r, y1 - r, Math.PI / 2);
  return pts;
}

// Darker shade of a colour for the dry edge (spec 4.2), at alpha .35.
function edgeOf(hex, k = 0.45, alpha = 0.35) {
  const n = parseInt(hex.slice(1), 16);
  const c = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(v * (1 - k)));
  if (hex === INK.snow) return `rgba(96,128,168,${alpha})`;
  return `rgba(${c[0]},${c[1]},${c[2]},${alpha})`;
}

// ---- The tracks a cursor follows ------------------------------------------------------------

class Track {
  constructor(id, at) { this.id = id; this.pos = at; this.t = 0; this.segs = []; }
  hold(until) {
    if (until > this.t + 1e-6) this.segs.push({ k: 'hold', t0: this.t, t1: until, a: this.pos });
    this.t = Math.max(this.t, until);
    return this;
  }
  move(to, dur, bend = 0.12) {
    const a = this.pos;
    const d = dist(a, to);
    if (d < 0.01) return this.hold(this.t + dur);
    // A gentle arc that always bows upward (a cursor lifted between strokes), never below the line.
    const c = [(a[0] + to[0]) / 2 - (to[1] - a[1]) * bend * 0.5, (a[1] + to[1]) / 2 - Math.abs(to[0] - a[0]) * Math.abs(bend) * 0.6 - d * 0.04];
    this.segs.push({ k: 'move', t0: this.t, t1: this.t + dur, a, b: to, c });
    this.t += dur;
    this.pos = to;
    return this;
  }
  draw(s, dur) {
    s.t0 = this.t;
    s.t1 = this.t + dur;
    this.segs.push({ k: 'stroke', t0: s.t0, t1: s.t1, s });
    this.t = s.t1;
    this.pos = [s.p[(s.n - 1) * 3], s.p[(s.n - 1) * 3 + 1]];
    return this;
  }
  path(pts, dur) {
    this.segs.push({ k: 'path', t0: this.t, t1: this.t + dur, p: pts, n: pts.length / 2 });
    this.t += dur;
    this.pos = [pts[pts.length - 2], pts[pts.length - 1]];
    return this;
  }
}

// ---- Geometry: trees, forts, ornament spots ---------------------------------------------------

function treeGeom(T, rng, big) {
  const trunkH = T.h * 0.13;
  const F = T.h - trunkH;
  const n = T.tiers;
  const th = F * (n === 2 ? 0.6 : n === 3 ? 0.5 : 0.43);
  const step = (F - th) / (n - 1);
  const shrink = n === 2 ? 0.32 : n === 3 ? 0.26 : 0.2;
  const tiers = [];
  for (let i = 0; i < n; i += 1) {
    const yb = T.base - trunkH - i * step;
    const ya = yb - th * (i === n - 1 ? 1.05 : 1);
    const hw = T.hw * (1 - i * shrink);
    tiers.push({ i, cx: T.cx, yb, ya, hw, poly: tierPoly(T.cx, ya, yb, hw, rng) });
  }
  return { ...T, big, trunkH, tiers, top: tiers[n - 1].ya };
}

// A scalloped triangle: zig-zag bough tips up both sides, scallops along the skirt.
function tierPoly(cx, ya, yb, hw, rng) {
  const j = () => (rng() - 0.5) * 2; // +-1, times the jitter below
  const pts = [];
  const side = (dir) => {
    const tips = hw > 26 ? 3 : 2;
    const out = [];
    for (let k = 1; k <= tips; k += 1) {
      const u = k / (tips + 0.35);
      const notch = Math.max(0, u - 0.5 / (tips + 1));
      out.push([cx + dir * hw * notch * 0.86, ya + (yb - ya) * notch + 1]);
      out.push([cx + dir * (hw * u + 1.5 + j()), ya + (yb - ya) * u + 1.2 + j() * 0.8]);
    }
    return out;
  };
  const left = side(-1).reverse();
  const right = side(1);
  pts.push([cx - hw, yb]);
  pts.push(...left);
  pts.push([cx + j() * 0.6, ya]);
  pts.push(...right);
  pts.push([cx + hw, yb]);
  const scallops = Math.max(2, Math.round((2 * hw) / 13));
  for (let k = 1; k <= scallops; k += 1) {
    const x0 = cx + hw - ((k - 1) / scallops) * 2 * hw;
    const x1 = cx + hw - (k / scallops) * 2 * hw;
    const dip = 2.6 + j() * 0.6;
    for (let m = 1; m <= 4; m += 1) {
      const u = m / 4;
      pts.push([lerp(x0, x1, u), yb + Math.sin(u * Math.PI) * dip - (m === 4 ? 0.8 : 0)]);
    }
  }
  return pts;
}

// The silhouette's top at x (star included): what a lobbed ball must clear.
export function treeTopAt(tree, x, starR = 0) {
  let top = Infinity;
  for (const tier of tree.tiers) {
    const dx = Math.abs(x - tier.cx);
    if (dx > tier.hw + 3) continue;
    top = Math.min(top, tier.ya + (tier.yb - tier.ya) * Math.min(1, dx / tier.hw) - 4);
  }
  if (starR) {
    const cy = tree.top - starR * 0.55;
    const dx = Math.abs(x - tree.cx);
    if (dx < starR + 2) top = Math.min(top, cy - Math.sqrt(Math.max(0, (starR + 2) ** 2 - dx * dx)));
  }
  return top;
}

export function insideTree(tree, x, y) {
  return tree.tiers.some((t) => {
    if (y > t.yb || y < t.ya) return false;
    return Math.abs(x - t.cx) <= t.hw * ((y - t.ya) / (t.yb - t.ya));
  });
}

function fortGeom(L, side, rng) {
  const F = L.forts[side];
  const bottom = L.crest + 3;
  const rows = L.rows;
  const rh = (bottom - F.top) / rows.length;
  const blocks = [];
  rows.forEach((count, r) => {
    const y1 = bottom - r * rh;
    const y0 = y1 - rh;
    const inset = count === rows[0] ? 0 : (F.x1 - F.x0) / rows[0] / 2;
    const a = F.x0 + inset;
    const bw = (F.x1 - F.x0 - 2 * inset) / count;
    const row = [];
    for (let k = 0; k < count; k += 1) {
      const jx = () => (rng() - 0.5) * 2.4;
      row.push({ x0: a + k * bw + 0.9 + jx() * 0.4, x1: a + (k + 1) * bw - 0.9 + jx() * 0.4, y0: y0 + 0.7 + jx() * 0.3, y1: y1 - 0.5, row: r });
    }
    if (side === 'zed') row.reverse();
    blocks.push(...row);
  });
  const topRow = blocks.filter((b) => b.row === rows.length - 1).sort((p, q) => p.x0 - q.x0);
  const crenels = [topRow[0], topRow[Math.floor(topRow.length / 2)], topRow[topRow.length - 1]].map((b) => {
    const w = (b.x1 - b.x0) * 0.55;
    const cx = (b.x0 + b.x1) / 2;
    return { x0: cx - w / 2, x1: cx + w / 2, y0: b.y0 - rh * 0.5, y1: b.y0 + 1 };
  });
  if (side === 'zed') crenels.reverse();
  const flagX = side === 'pip' ? F.x0 + (F.x1 - F.x0) * 0.32 : F.x1 - (F.x1 - F.x0) * 0.32;
  return { ...F, side, bottom, rh, blocks, crenels, flagX, flagTop: F.top - rh * 0.5 - (L.name === 'S' ? 17 : 21) };
}

// ---- Strokes and paint ops --------------------------------------------------------------------

function makeStroke(plan, o) {
  const { bot, color, parts, width, shadow = false, edge = null, edgePoly = null, profile = null } = o;
  let pts = [];
  for (const [path, spacing] of parts) {
    const r = resample(path, spacing);
    pts = pts.length ? pts.concat(r.slice(dist(pts[pts.length - 1], r[0]) < 0.01 ? 1 : 0)) : r;
  }
  const n = pts.length;
  const p = new Float32Array(n * 3);
  const phase = plan.rng() * 40;
  let s = 0;
  for (let i = 0; i < n; i += 1) {
    if (i) s += dist(pts[i - 1], pts[i]);
    const prof = profile ? profile(n > 1 ? i / (n - 1) : 0) : 1;
    p[i * 3] = pts[i][0];
    p[i * 3 + 1] = pts[i][1];
    p[i * 3 + 2] = Math.max(0.5, width * prof * (0.82 + 0.32 * noise(s / 18 + phase, plan.noiseSeed)));
  }
  const stroke = { id: plan.strokes.length, bot, color, shadow, edge, edgePoly: edgePoly ? Float32Array.from(closeLoop(edgePoly).flat()) : null, p, n, len: s, t0: 0, t1: 0 };
  plan.strokes.push(stroke);
  return stroke;
}

const startOf = (s) => [s.p[0], s.p[1]];

// Draws strokes in order, with a quick hop between them, to fill [track.t, end].
function drawSeq(track, strokes, end, moveFactor = 2.6, minDraw = 0.06) {
  const gaps = [];
  let at = track.pos;
  for (const s of strokes) { gaps.push(dist(at, startOf(s))); at = [s.p[(s.n - 1) * 3], s.p[(s.n - 1) * 3 + 1]]; }
  const window = end - track.t;
  const total = (r) => strokes.reduce((sum, s, i) => sum + Math.max(minDraw, s.len / r) + (gaps[i] > 0.5 ? Math.max(0.07, gaps[i] / (moveFactor * r)) : 0), 0);
  let lo = 1;
  let hi = 20000;
  for (let k = 0; k < 40; k += 1) { const mid = (lo + hi) / 2; if (total(mid) > window) lo = mid; else hi = mid; }
  const r = hi;
  strokes.forEach((s, i) => {
    if (gaps[i] > 0.5) track.move(startOf(s), Math.max(0.07, gaps[i] / (moveFactor * r)), 0.08);
    track.draw(s, Math.max(minDraw, s.len / r));
  });
  track.hold(end);
}

// ---- The plan ---------------------------------------------------------------------------------

// The plan, all at once (tests, the next loop when its slices did not finish in time).
export function buildPlan(layoutName = 'S', seed = DEFAULT_SEED, loop = 0, tunePace = false) {
  return drain(planSteps(layoutName, seed, loop, tunePace));
}

function drain(steps) {
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

// The same plan in steps (a generator that yields between phases and tree jobs), so the
// page can build it in short slices: the first build runs before the JIT has warmed up.
export function* planSteps(layoutName = 'S', seed = DEFAULT_SEED, loop = 0, tunePace = false) {
  const L = LAYOUTS[layoutName];
  if (!L) throw new Error(`unknown layout ${layoutName}`);
  const rng = seeded((seed + 7919 * loop) >>> 0);
  const plan = {
    layout: L, seed, loop, rng, noiseSeed: Math.floor(rng() * 1e6), strokes: [], bakes: [], fx: [], bubbles: [], wobbles: [], waves: [],
    offs: { pip: [], fern: [], momo: [], zed: [] }, throws: [], ornaments: [], tracks: {}, tunePace,
  };
  const S = L.name === 'S';
  const trees = L.trees.map((T, i) => treeGeom(T, rng, i === 0));
  const big = trees[0];
  const forts = { pip: fortGeom(L, 'pip', rng), zed: fortGeom(L, 'zed', rng) };
  yield;
  plan.trees = trees;
  plan.forts = forts;
  const starR = L.star;
  plan.star = { x: big.cx, y: big.top - starR * 0.55, r: starR };
  const tr = Object.fromEntries(BOT_IDS.map((id) => [id, new Track(id, L.home[id])]));
  plan.tracks = { pip: tr.pip.segs, fern: tr.fern.segs, momo: tr.momo.segs, zed: tr.zed.segs };
  const unit = L.w / 360; // travel speeds scale with the stage
  const travel = (a, b, speed = 260) => clamp(0.14 + dist(a, b) / (speed * Math.sqrt(unit)), 0.16, 1.3);

  // ---- Fern paints the pines, Momo loads them with snow (from ~0.8 s to ~13 s) ----
  // Everyone sets off from home at 0.1 s (the loop before ended there).
  for (const id of BOT_IDS) tr[id].hold(0.1);
  tr.momo.move([big.cx - big.hw - 10, big.base - big.h * 0.8], 0.8, 0.12);
  yield;
  yield* scheduleTrees(plan, L, trees, tr.fern, tr.momo, travel);
  tr.momo.move(L.spots.momoRest, travel(tr.momo.pos, L.spots.momoRest));

  // ---- Pip and Zed build their forts, with throw 0 in the middle (1.2-~13.5 s) ----
  const nBlocks = forts.pip.blocks.length;
  let best = { bt: 0, nb: 0 };
  for (let nb = 1; nb < nBlocks; nb += 1) {
    const bt = Math.min(L.blockCap, 4.45 / nb, 5.0 / (nBlocks - nb));
    if (bt >= best.bt) best = { bt, nb };
  }
  const throw0 = {};
  for (const side of ['pip', 'zed']) {
    const t = tr[side];
    const f = forts[side];
    const first = f.blocks[0];
    t.move([side === 'pip' ? first.x0 : first.x1, first.y1 - 1], 0.9, side === 'pip' ? 0.1 : -0.1);
    const breakAt = side === 'pip' ? 5.7 : 6.0;
    f.blocks.forEach((b, k) => {
      if (k === best.nb) { t.hold(breakAt); throw0[side] = t.pos; t.hold(7.2); }
      buildBlock(plan, t, b, side, best.bt, travel);
    });
    // Crenellations (0.3 s each), then the flag (0.9 s).
    for (const c of f.crenels) {
      const s = makeStroke(plan, {
        bot: side, color: INK.snow, width: (c.y1 - c.y0) * 0.95, parts: [[[[c.x0 + 1.5, (c.y0 + c.y1) / 2], [c.x1 - 1.5, (c.y0 + c.y1) / 2 + 0.3]], 1.5]],
        edge: edgeOf(INK.block, 0.25, 0.75), edgePoly: roundRect(c.x0, c.y0, c.x1, c.y1, Math.min(2.5, (c.y1 - c.y0) / 2)),
      });
      t.move(startOf(s), 0.1, 0.05);
      t.draw(s, 0.2);
    }
    const fx = f.flagX;
    const pole = makeStroke(plan, { bot: side, color: INK.pole, width: 1.7, parts: [[[[fx, f.top + 1], [fx + 0.4, f.flagTop]], 2]] });
    t.move(startOf(pole), 0.12, 0.1);
    t.draw(pole, 0.3);
    const fl = [[fx + 0.5, f.flagTop], [fx + 12, f.flagTop + 4.2], [fx + 0.5, f.flagTop + 8.5]];
    const flag = makeStroke(plan, {
      bot: side, color: BOT[side].tag, width: 2.6, parts: [[closeLoop(fl), 1.5], [closeLoop(scaleAbout(fl, fx + 4.5, f.flagTop + 4.2, 0.45)), 1.5]],
      edge: edgeOf(BOT[side].tag), edgePoly: fl,
    });
    t.draw(flag, 0.48);
    yield;
  }

  yield;
  // ---- Throw 0 (the tease, spec 2.2/R5): Pip scoops a ball and lobs it at Zed mid-build ----
  {
    const at = throw0.pip;
    const loopPts = [];
    for (let k = 0; k <= 16; k += 1) { const a = (k / 16) * TAU; loopPts.push(at[0] + Math.sin(a) * 3, at[1] - 2 + -Math.cos(a) * 2.2 + 2.2); }
    // Pip's track already holds there from 5.7; carve the scoop and wind-up into it.
    carvePath(tr.pip.segs, 5.76, 6.06, Float32Array.from(loopPts));
    plan.fx.push({ k: 'scoop', t0: 5.76, t1: 6.06, bot: 'pip', r: L.throwR });
    addThrow(plan, { n: 0, by: 'pip', t: 6.4, from: at, to: throw0.zed, outcome: 'hit', target: 'zed', words: ['Hee hee!'], flight: 0.5 });
  }

  yield;
  // ---- Ammo (14-17 s): three snowballs beside each fort ----
  const ammoAt = {};
  for (const side of ['pip', 'zed']) {
    const t = tr[side];
    const f = forts[side];
    const r = L.ball * 0.95;
    const dir = side === 'pip' ? 1 : -1;
    const baseX = side === 'pip' ? f.x0 + r + 3 : f.x1 - r - 3;
    const gy = Math.min(L.crest + (L.h - L.crest) * 0.22, L.h - 14 - L.tagH - r);
    const spots = [[baseX, gy], [baseX + dir * (2 * r + 1), gy + 0.6], [baseX + dir * (r + 0.5), gy - 2 * r * 0.85]];
    ammoAt[side] = spots;
    t.hold(14.0);
    const balls = spots.map((c) => snowball(plan, side, c, r));
    drawSeq(t, balls, 16.4);
  }

  yield;
  // ---- The fight (17-36 s), spec 2.3 ----
  const sp = L.spots;
  tr.pip.move(sp.pipThrow, travel(tr.pip.pos, sp.pipThrow)).hold(17.0);
  tr.zed.move(sp.zedThrow, travel(tr.zed.pos, sp.zedThrow)).hold(17.0);
  const zf = forts.zed;
  const pf = forts.pip;
  // A wall target u of the way along the target fort from its inner end; moved
  // outward (deterministically) until the lob clears the big tree.
  const wallZ = (u, v = 0.55) => ({ wall: (w) => [lerp(zf.x0, zf.x1, w), lerp(zf.top, zf.bottom, v)], u });
  const wallP = (u, v = 0.55) => ({ wall: (w) => [lerp(pf.x1, pf.x0, w), lerp(pf.top, pf.bottom, v)], u });
  const ground = (x, v = 0.4) => [x, crestY(L, x) + (L.h - L.crest) * v];
  const pick = (a, b) => (rng() < 0.5 ? a : b);
  addThrow(plan, { n: 1, by: 'pip', t: 17.5, from: sp.pipThrow, to: wallZ(0.62, 0.32), outcome: 'wall' });
  addThrow(plan, { n: 2, by: 'zed', t: 19.0, from: sp.zedThrow, to: wallP(0.62, 0.32), outcome: 'wall' });
  addThrow(plan, { n: 3, by: 'pip', t: 20.6, from: sp.pipThrow, to: sp.zedThrow, outcome: 'hit', target: 'zed', words: [pick('Hee hee!', 'Got me!')] });
  // Momo walks over to Pip's fort and rolls two snowballs of its own (spec 2.2).
  {
    const t = tr.momo;
    t.hold(19.9);
    const r = L.ball * 0.95;
    const c0 = [sp.momoFight[0] + 6 + r, Math.min(crestY(L, sp.momoFight[0]) + (L.h - L.crest) * 0.55, L.h - 14 - L.tagH - r)];
    const balls = [snowball(plan, 'momo', c0, r), snowball(plan, 'momo', [c0[0] + 2 * r + 1.5, c0[1] + 0.5], r)];
    t.move([c0[0] - r, c0[1]], travel(t.pos, c0, 320));
    drawSeq(t, balls, 21.7);
    t.move(sp.momoFight, 0.3);
  }
  yield;
  addThrow(plan, { n: 4, by: 'momo', t: 22.4, from: sp.momoFight, to: ground(lerp(sp.momoFight[0], zf.x0, 0.36), 0.45), outcome: 'snow', words: ['Oops!'] });
  if (rng() < 0.5) {
    const behind = ground(Math.max(6, sp.pipThrow[0] - 10), 0.32);
    addThrow(plan, { n: 5, by: 'zed', t: 23.4, from: sp.zedThrow, to: behind, outcome: 'snow', target: 'pip', duck: true, words: ['Missed me!'] });
  } else {
    addThrow(plan, { n: 5, by: 'zed', t: 23.4, from: sp.zedThrow, to: sp.pipThrow, outcome: 'hit', target: 'pip', words: ['Brrr!'] });
  }
  if (rng() < 0.5) addThrow(plan, { n: 6, by: 'zed', t: 25.0, from: sp.zedThrow, to: sp.momoFight, outcome: 'hit', target: 'momo', words: ['Brrr!'] });
  else addThrow(plan, { n: 6, by: 'zed', t: 25.0, from: sp.zedThrow, to: wallP(0.86, 0.36), outcome: 'wall' });
  yield;
  {
    const topTier = big.tiers[big.tiers.length - 1];
    const bough = [big.cx - topTier.hw * 0.42, lerp(topTier.ya, topTier.yb, 0.62)];
    addThrow(plan, { n: 7, by: 'pip', t: 26.8, from: sp.pipThrow, to: bough, outcome: 'bough', hop: 'fern', words: ['Hey!'], wordsBy: 'fern' });
  }
  {
    const a = addThrow(plan, { n: 8, by: 'pip', t: 28.5, from: sp.pipThrow, to: wallZ(0.5, 0.3), outcome: 'wall' });
    const toM = wallZ(0.8, 0.4);
    const flightM = flightTime(L, sp.momoFight, toM.wall(toM.u));
    addThrow(plan, { n: 8, by: 'momo', t: a.t1 + 0.15 - flightM, from: sp.momoFight, to: toM, outcome: 'wall', flight: flightM });
  }
  yield;
  // Throw 9: Zed rolls a big snowball (30.5-32 s) and lobs it high into the middle of the field.
  {
    const mid = ground(lerp(big.cx + big.hw, zf.x0, 0.5), 0.42);
    plan.fx.push({ k: 'scoop', t0: 30.5, t1: 31.86, bot: 'zed', r: L.ball * 1.8, big: true });
    const loopPts = [];
    const at = sp.zedThrow;
    for (let k = 0; k <= 40; k += 1) { const a = (k / 40) * TAU * 2.5; loopPts.push(at[0] + Math.sin(a) * 4, at[1] + (1 - Math.cos(a)) * 1.6); }
    tr.zed.hold(30.5);
    tr.zed.path(Float32Array.from(loopPts), 1.5);
    const who = S ? ['pip', 'fern'] : ['pip', 'fern', 'momo', 'zed'];
    addThrow(plan, { n: 9, by: 'zed', t: 32.2, from: at, to: mid, outcome: 'snow', big: true, flight: 1.4, whoa: who });
  }
  // Pip, Zed and Momo hold their spots between throws (the throws carve their wind-ups in).
  tr.pip.hold(34.5);
  tr.zed.hold(34.5);
  tr.momo.hold(34.5);
  for (const id of BOT_IDS) plan.offs[id].push({ k: 'hop', t0: 34.5, t1: 34.8, h: 8 });

  yield;
  // ---- Fern hangs ornaments (22-36 s) ----
  const spotsByTree = ornamentSpots(plan, trees, L, rng);
  scheduleOrnaments(plan, L, tr.fern, trees, spotsByTree, travel);

  yield;
  // ---- Truce (36-44 s): one ornament each on the big tree, then Momo's garland; Zed's star ----
  truce(plan, L, tr, big, spotsByTree[0].truce, travel);
  star(plan, L, tr.zed, big, travel);

  yield;
  // ---- Gather, Ta-da, the coda, wave and leave ----
  const g = L.gather;
  for (const id of BOT_IDS) {
    const t = tr[id];
    if (t.t < 46.5) { if (dist(t.pos, g[id]) > 0.5) t.move(g[id], Math.min(travel(t.pos, g[id]), Math.max(0.2, 46.5 - t.t))); t.hold(46.5); }
    if (dist(t.pos, g[id]) > 0.5) t.move(g[id], 0.5);
    t.hold(52.0);
  }
  plan.bubbles.push({ bot: 'fern', t0: 49.0, t1: 50.2, word: 'Ta-da!' });
  {
    const fl = flightTime(L, g.pip, g.zed);
    addThrow(plan, { n: 10, by: 'pip', t: 51.38 - fl, from: g.pip, to: g.zed, outcome: 'hit', target: 'zed', words: ['Hee hee!'], flight: fl, coda: true });
  }
  // A wave, then each bot walks home (one after another, so the labels never cross in a
  // heap) and waits there on the fresh snow with small idle drifts; a staggered hop just
  // before the loop starts again. The home spots are where the next loop begins.
  const homeOrder = ['zed', 'pip', 'momo', 'fern'];
  for (const id of BOT_IDS) {
    const k = BOT_IDS.indexOf(id);
    plan.offs[id].push({ k: 'drift', t0: 46.6, t1: 50.0, ax: 2, ay: 1.2, period: 2 + k * 0.3, ph: k * 1.7 });
    plan.waves.push({ bot: id, t0: 52.0, t1: 52.4 });
    const t = tr[id];
    const go = 52.5 + homeOrder.indexOf(id) * 0.45;
    t.hold(go);
    t.move(L.home[id], Math.min(1.5, travel(t.pos, L.home[id])), id === 'zed' && L.name === 'S' ? 0.35 : 0.12);
    t.hold(LOOP_S);
    plan.offs[id].push({ k: 'drift', t0: 55.4, t1: 58.9, ax: 1.6, ay: 1, period: 2.2 + k * 0.35, ph: k * 1.3 });
    plan.offs[id].push({ k: 'hop', t0: 59.0 + k * 0.18, t1: 59.3 + k * 0.18, h: 5 });
  }
  yield;
  return yield* finish(plan);
}

// Replaces whatever the track does in [t0, t1] with a path (it must be a hold there).
function carvePath(segs, t0, t1, pts) {
  const i = segs.findIndex((s) => s.t0 <= t0 + 1e-9 && s.t1 >= t1 - 1e-9 && s.k === 'hold');
  if (i < 0) throw new Error('carvePath: no hold to carve');
  const h = segs[i];
  const parts = [];
  if (t0 > h.t0) parts.push({ ...h, t1: t0 });
  parts.push({ k: 'path', t0, t1, p: pts, n: pts.length / 2 });
  if (t1 < h.t1) parts.push({ ...h, t0: t1 });
  segs.splice(i, 1, ...parts);
}

function buildBlock(plan, t, b, side, bt, travel) {
  const r = Math.min(3, (b.y1 - b.y0) / 3);
  const outline = roundRect(b.x0, b.y0, b.x1, b.y1, r);
  const ordered = side === 'pip' ? outline.slice(15).concat(outline.slice(0, 15)) : outline.slice(10).concat(outline.slice(0, 10));
  const h = b.y1 - b.y0;
  const d = h * 0.27;
  const inner = roundRect(b.x0 + d, b.y0 + d, b.x1 - d, b.y1 - d, Math.max(0.5, r - d));
  const o = makeStroke(plan, { bot: side, color: INK.block, width: 1.7, parts: [[closeLoop(ordered), 3]], profile: (u) => 0.9 + 0.5 * Math.sin(u * Math.PI) });
  const f = makeStroke(plan, {
    bot: side, color: INK.snow, width: h * 0.56, parts: [[closeLoop(inner), 3], [[[b.x0 + d + 1, (b.y0 + b.y1) / 2], [b.x1 - d - 1, (b.y0 + b.y1) / 2]], 3]],
    edge: edgeOf(INK.snow), edgePoly: outline,
  });
  const mv = Math.min(0.16, travel(t.pos, startOf(o)));
  t.move(startOf(o), mv, 0.06);
  const rest = bt - mv - 0.05;
  t.draw(o, rest * 0.42);
  t.move(startOf(f), 0.05, 0);
  t.draw(f, rest * 0.58);
}

function snowball(plan, bot, c, r) {
  const pts = [];
  for (let k = 0; k <= 40; k += 1) {
    const u = k / 40;
    const a = u * TAU * 1.35 - Math.PI / 2;
    const rr = r * (1 - u * 0.62);
    pts.push([c[0] + Math.cos(a) * rr * 0.62, c[1] + Math.sin(a) * rr * 0.62]);
  }
  const circle = [];
  for (let k = 0; k < 16; k += 1) circle.push([c[0] + Math.cos((k / 16) * TAU) * r, c[1] + Math.sin((k / 16) * TAU) * r]);
  return makeStroke(plan, { bot, color: INK.snow, width: r * 0.95, shadow: true, parts: [[pts, 2]], edge: edgeOf(INK.snow), edgePoly: circle });
}

export function flightTime(L, from, to) {
  return 0.75 + (0.25 * Math.abs(to[0] - from[0])) / L.w;
}

// A throw: wind-up offsets, the held ball, the flight, what happens where it lands.
function addThrow(plan, o) {
  if (o.to.wall) {
    const { wall, u } = o.to;
    let w = u;
    for (; w < 0.95; w += 0.04) {
      const probe = lob(plan, { ...o, to: wall(w) });
      if (probe.clears) break;
    }
    o = { ...o, to: wall(Math.min(w, 0.95)) };
  }
  const ball = lob(plan, o);
  const r = ball.r;
  const t1 = ball.t1;
  plan.offs[o.by].push({ k: 'wind', t0: o.t - 0.34, t1: o.t, dir: o.to[0] >= o.from[0] ? 1 : -1 });
  plan.fx.push({ k: 'held', t0: o.t - 0.34, t1: o.t, bot: o.by, r });
  plan.fx.push(ball);
  plan.throws.push(ball);
  const lifeP = o.big ? 0.9 : 0.55;
  // A hit bursts bigger (it lands on a bot's cursor), scaled up on the small stages.
  const hitPuff = o.outcome === 'hit' || o.outcome === 'bough';
  plan.fx.push({ k: 'puff', t0: t1, t1: t1 + lifeP, x: o.to[0], y: o.to[1], n: o.big ? 22 : hitPuff ? 14 : 10, s: plan.layout.puff * (hitPuff ? 1.15 : 1), seed: plan.throws.length * 97 + plan.loop * 13 + 5, big: !!o.big });
  if (o.outcome === 'wall') plan.bakes.push(splat(plan, t1, o.to, 'wall'));
  if (o.outcome === 'snow') plan.bakes.push(splat(plan, t1, o.to, o.big ? 'bigcrater' : 'crater'));
  if (o.outcome === 'hit') plan.wobbles.push({ bot: o.target, t0: t1, t1: t1 + 0.6 });
  if (o.duck) plan.offs.pip.push({ k: 'duck', t0: t1 - 0.45, t1: t1 + 0.15 });
  if (o.hop) plan.offs[o.hop].push({ k: 'hop', t0: t1, t1: t1 + 0.3, h: 6 });
  const speaker = o.wordsBy || (o.outcome === 'hit' || o.duck ? o.target : o.by);
  // After a hit the burst shows first, then the giggle (fixer V2).
  const say = hitPuff ? t1 + 0.25 : t1;
  if (o.words) plan.bubbles.push({ bot: speaker, t0: say, t1: say + 1.2, word: o.words[0] });
  if (o.whoa) o.whoa.forEach((id, k) => plan.bubbles.push({ bot: id, t0: t1 + k * 0.12, t1: t1 + 1.2 + k * 0.12, word: 'Whoa!' }));
  return ball;
}

// The flight of one ball: a parabola from the release point to the target.
function lob(plan, o) {
  const L = plan.layout;
  const r = o.big ? L.ball * 1.8 : L.throwR;
  const flight = o.flight || flightTime(L, o.from, o.to);
  const t0 = o.t;
  const t1 = t0 + flight;
  const y0 = o.from[1];
  const y1 = o.to[1];
  // Apex: clamp(0.32 |dx|, 28, apexMax) above the higher end, raised until every
  // throw that crosses the big tree clears its outline (star included) by 8 units.
  const higher = Math.min(y0, y1);
  const apexMax = higher - 6 - r;
  let H = clamp(0.32 * Math.abs(o.to[0] - o.from[0]), 28, apexMax);
  const big = plan.trees[0];
  const crosses = o.outcome !== 'bough' && Math.min(o.from[0], o.to[0]) < big.cx - big.hw && Math.max(o.from[0], o.to[0]) > big.cx + big.hw;
  const ball = { k: 'ball', n: o.n, t0, t1, x0: o.from[0], y0, x1: o.to[0], y1, r, big: !!o.big, by: o.by, outcome: o.outcome, crosses };
  const fit = () => {
    ball.h = parabolaH(y0, y1, higher - H);
    if (!crosses) return true;
    for (let x = big.cx - big.hw - 4; x <= big.cx + big.hw + 4; x += 1) {
      const s = (x - ball.x0) / (ball.x1 - ball.x0);
      if (s < 0 || s > 1) continue;
      if (ballY(ball, s) + r > treeTopAt(big, x, L.star) - 8) return false;
    }
    return true;
  };
  while (!fit() && H < apexMax) H = Math.min(apexMax, H + 1);
  ball.apexY = higher - H;
  ball.clears = fit();
  return ball;
}

// y(s) = (1-s) y0 + s y1 - 4 h s (1-s), with h chosen so the vertex is at apexY.
function parabolaH(y0, y1, apexY) {
  const d = y1 - y0;
  const A = y0 - apexY;
  return (d + 2 * A + 2 * Math.sqrt(Math.max(0, A * (A + d)))) / 4;
}
export const ballY = (b, s) => (1 - s) * b.y0 + s * b.y1 - 4 * b.h * s * (1 - s);

function splat(plan, t, at, type) {
  const rng = plan.rng;
  const lobes = 5 + Math.floor(rng() * 3);
  const size = type === 'bigcrater' ? 13 : 6 + rng() * 3;
  return { k: type, t, x: at[0], y: at[1], size, lobes, rot: rng() * TAU, seed: Math.floor(rng() * 1e6) };
}

// ---- Trees: Fern paints, Momo snows (spec 2.2, R2) ----

function* scheduleTrees(plan, L, trees, fern, momo, travel) {
  // Fern works round-robin over the trees, one tier at a time, bottom to top; Momo
  // snows each tier as soon as Fern leaves it. Fern only paints tier k+1 of a tree
  // after Momo has snowed tier k of it, so the next tier always covers the inner
  // ends of the snow (the snow-laden look, spec 2.2 R2), whatever the timing.
  // One pass at a given pace; the pace is tuned until Fern's last tier ends near 12 s.
  const order = trees.length === 3 ? [trees[0], trees[1], trees[2]] : [trees[0], trees[1]];
  const most = Math.max(...order.map((t) => t.tiers.length));
  const jobs = [];
  for (let k = 0; k < most; k += 1) for (const tree of order) if (k < tree.tiers.length) jobs.push({ tree, k });
  function* runOnce(pace, commit) {
    const clone = (tk) => Object.assign(new Track(tk.id, tk.pos), { t: tk.t });
    const f = commit ? fern : clone(fern);
    const m = commit ? momo : clone(momo);
    const saved = plan.strokes.length;
    const savedRng = plan.rng;
    if (!commit) plan.rng = seeded(4242);
    const fast = (a, b, speed) => Math.max(0.1, travel(a, b, speed) * 0.62) / pace;
    const snowed = new Map();
    const queue = [];
    const snowNext = () => {
      const job = queue.shift();
      const snow = snowStrokes(plan, job.tier, job.next);
      m.hold(Math.max(m.t, job.ready - fast(m.pos, startOf(snow[0]), 380)));
      if (dist(m.pos, startOf(snow[0])) > 0.5) m.move(startOf(snow[0]), fast(m.pos, startOf(snow[0]), 380));
      m.hold(job.ready);
      snow.forEach((sn) => {
        sn.part = `snow:${job.key}`;
        if (dist(m.pos, startOf(sn)) > 0.5) m.move(startOf(sn), Math.max(0.07, fast(m.pos, startOf(sn), 520) * 0.6), 0.1);
        m.draw(sn, (0.1 + sn.len / 210) / pace);
      });
      snowed.set(job.key, m.t);
    };
    for (let j = 0; j < jobs.length; j += 1) {
      const { tree, k } = jobs[j];
      const key = `${trees.indexOf(tree)}:${k}`;
      if (k > 0) {
        const need = `${trees.indexOf(tree)}:${k - 1}`;
        while (!snowed.has(need)) snowNext();
        f.hold(snowed.get(need) + 0.02);
      }
      if (k === 0) {
        const tb = tree.base + 3;
        const tt = tree.tiers[0].yb + 1;
        const tw = tree.hw * 0.11 + 1.6;
        const trunk = [
          makeStroke(plan, { bot: 'fern', color: INK.trunk, width: tw, parts: [[[[tree.cx - tw * 0.3, tb], [tree.cx - tw * 0.25, tt]], 2]] }),
          makeStroke(plan, { bot: 'fern', color: INK.trunk, width: tw * 0.8, parts: [[[[tree.cx + tw * 0.35, tt], [tree.cx + tw * 0.3, tb]], 2]] }),
        ];
        if (j === 0) f.move(startOf(trunk[0]), 0.8, 0.15);
        else f.move(startOf(trunk[0]), fast(f.pos, startOf(trunk[0]), 460));
        trunk.forEach((sk, i) => { if (i) f.move(startOf(sk), 0.07, 0); f.draw(sk, 0.16 / pace); });
      }
      const tier = tree.tiers[k];
      const next = tree.tiers[k + 1];
      const s = tierStroke(plan, tier, k % 2 ? INK.pine2 : INK.pine);
      s.part = `tier:${key}`;
      f.move(startOf(s), fast(f.pos, startOf(s), 460));
      f.draw(s, clamp(0.42 + s.len / 1500, 0.5, 1.05) / pace);
      queue.push({ key, tier, next, ready: f.t });
      for (const fl of flickStrokes(plan, tier, next, next ? 1 : 2)) {
        f.move(startOf(fl), Math.max(0.07, fast(f.pos, startOf(fl), 520) * 0.6), 0.1);
        f.draw(fl, 0.13 / pace);
      }
      yield;
    }
    while (queue.length) snowNext();
    // A snow mound at every trunk.
    for (const tree of order) {
      const mound = moundStroke(plan, tree);
      m.move(startOf(mound), fast(m.pos, startOf(mound), 420));
      m.draw(mound, (0.16 + mound.len / 160) / pace);
    }
    const end = f.t;
    if (!commit) { plan.strokes.length = saved; plan.rng = savedRng; }
    return end;
  }
  // The pace is fixed per layout (LAYOUTS.*.treePace, tuned once so Fern's last tier
  // ends near 11.6 s; the unit test checks the window), so a plan costs one pass.
  if (plan.tunePace) {
    let pace = 1;
    for (let k = 0; k < 8; k += 1) pace = clamp(pace * ((drain(runOnce(pace, false)) - 1.2) / (11.6 - 1.2)), 0.85, 1.7);
    plan.tunedPace = pace;
  }
  yield* runOnce(L.treePace, true);
}

function tierStroke(plan, tier, color) {
  const { cx, ya, yb, hw } = tier;
  const th = yb - ya;
  const side = Math.hypot(hw, th);
  const r = (hw * th) / (side + hw);
  const icx = cx;
  const icy = yb - r;
  const width = clamp(hw * 0.13, 4.2, 6);
  const parts = [[closeLoop(tier.poly), 2.2]];
  for (let d = width * 0.95; d < r - width * 0.25; d += width * 0.9) {
    const f = 1 - d / r;
    parts.push([closeLoop(scaleAbout(tier.poly, icx, icy, f)), 3]);
  }
  parts.push([[[icx - r * 0.3, icy + r * 0.15], [icx + r * 0.3, icy + r * 0.15]], 3]);
  return makeStroke(plan, { bot: 'fern', color, width, parts, edge: edgeOf(color, 0.5, 0.45), edgePoly: tier.poly });
}

// Snow along both sloping upper edges, heavy on the shoulders, with drips at the tips;
// the next tier up covers the inner ends (spec 2.2). The top tier also gets a cap.
function snowStrokes(plan, tier, next) {
  const { cx, ya, yb, hw } = tier;
  const out = [];
  const uEnd = next ? clamp((yb - (next.yb - 3)) / (yb - ya), 0.25, 0.7) : 0.42;
  const w = clamp(hw * 0.2, 4.6, 7.5);
  for (const dir of [-1, 1]) {
    const C = [cx + dir * (hw + 1.5), yb + 0.5];
    const A = [cx, ya];
    const ex = A[0] - C[0];
    const ey = A[1] - C[1];
    const len = Math.hypot(ex, ey);
    const nx = (ey / len) * -dir;
    const ny = (-ex / len) * -dir;
    const nrm = ny > 0 ? [-nx, -ny] : [nx, ny]; // pointing up (out of the tier)
    const pts = [];
    const steps = Math.max(6, Math.round((len * uEnd) / 1.5));
    for (let k = 0; k <= steps; k += 1) {
      const u = (k / steps) * uEnd;
      const wave = 1.2 + Math.sin(u * len * 0.55) * 0.8;
      pts.push([C[0] + ex * u + nrm[0] * wave, C[1] + ey * u + nrm[1] * wave]);
    }
    const ordered = dir < 0 ? pts : pts.reverse();
    out.push(makeStroke(plan, { bot: 'momo', color: INK.snow, width: w, shadow: true, parts: [[ordered, 2]], profile: (u) => { const v = dir < 0 ? u : 1 - u; return 0.62 + 0.55 * Math.sin(Math.min(1, v * 1.25 + 0.12) * Math.PI) * (v < 0.9 ? 1 : 0.85); } }));
    const tip = [C[0] - dir * 0.8, C[1] + 1.2];
    out.push(makeStroke(plan, { bot: 'momo', color: INK.snow, width: w * 0.48, shadow: true, parts: [[[tip, [tip[0] + dir * 0.4, tip[1] + 2.8 + plan.rng() * 1.6]], 1.2]], profile: (u) => 1 - u * 0.55 }));
  }
  if (!next) {
    const pts = [];
    for (let k = 0; k <= 18; k += 1) {
      const u = k / 18;
      const x = lerp(cx - hw * 0.36, cx + hw * 0.36, u);
      const yEdge = ya + (yb - ya) * Math.abs(x - cx) / hw;
      pts.push([x, yEdge - 1.6 - Math.sin(u * Math.PI) * 1.2]);
    }
    out.push(makeStroke(plan, { bot: 'momo', color: INK.snow, width: w * 0.95, shadow: true, parts: [[pts, 2]], profile: (u) => 0.7 + 0.45 * Math.sin(u * Math.PI) }));
  }
  return out;
}

function flickStrokes(plan, tier, next, count) {
  const out = [];
  const { cx, yb, ya, hw } = tier;
  const top = next ? next.yb + 2 : ya + (yb - ya) * 0.45;
  for (let k = 0; k < count; k += 1) {
    const y = lerp(top + 2, yb - 3, 0.35 + plan.rng() * 0.5);
    const half = hw * ((y - ya) / (yb - ya)) - 6;
    if (half < 2) continue;
    const dir = (k + Math.floor(plan.rng() * 2)) % 2 ? 1 : -1;
    const x = cx + dir * half * (0.25 + plan.rng() * 0.5);
    const color = k % 2 ? INK.needle : INK.light;
    out.push(makeStroke(plan, { bot: 'fern', color, width: 1.5, parts: [[[[x, y], [x + dir * 3.2, y + 1.6], [x + dir * 5.8, y + 3.6]], 1.2]], profile: (u) => 1 - u * 0.6 }));
  }
  return out;
}

function moundStroke(plan, tree) {
  const pts = [];
  const half = tree.hw * 0.5;
  for (let k = 0; k <= 16; k += 1) {
    const u = k / 16;
    pts.push([lerp(tree.cx - half, tree.cx + half, u), tree.base + 2.5 - Math.sin(u * Math.PI) * 2.6 + Math.sin(u * 9) * 0.5]);
  }
  return makeStroke(plan, { bot: 'momo', color: INK.snow, width: clamp(tree.hw * 0.2, 5, 7.5), shadow: true, parts: [[pts, 2]], profile: (u) => 0.6 + 0.5 * Math.sin(u * Math.PI) });
}

// ---- Ornaments ----

function ornamentSpots(plan, trees, L, rng) {
  return trees.map((tree, ti) => {
    const cands = [];
    tree.tiers.forEach((tier, k) => {
      const y = tier.yb - 2.5;
      const half = tier.hw * ((y - tier.ya) / (tier.yb - tier.ya)) - 3.5;
      const count = Math.max(1, Math.floor((2 * half) / 10.5) + 1);
      for (let m = 0; m < count; m += 1) {
        const x = count === 1 ? tier.cx : lerp(tier.cx - half, tier.cx + half, m / (count - 1));
        cands.push({ x: x + (rng() - 0.5) * 2, y: y + (rng() - 0.5) * 1.2, tier: k });
      }
    });
    const need = L.ornaments[ti] + (ti === 0 ? 3 : 0);
    const minD = 10;
    let chosen = [];
    let truce = [];
    for (let attempt = 0; attempt < 40 && chosen.length < need; attempt += 1) {
      const order = cands.map((c) => ({ c, r: rng() })).sort((a, b) => a.r - b.r).map((o) => o.c);
      const picked = [];
      truce = [];
      if (ti === 0) {
        // Truce spots first: Pip on the left, Zed on the right, Momo low in the middle.
        const low = tree.tiers.length > 2 ? 1 : 0;
        const row = cands.filter((c) => c.tier === low);
        const row0 = cands.filter((c) => c.tier === 0);
        const left = row.reduce((a, b) => (b.x < a.x ? b : a));
        const right = row.reduce((a, b) => (b.x > a.x ? b : a));
        const middle = row0.reduce((a, b) => (Math.abs(b.x - tree.cx) < Math.abs(a.x - tree.cx) ? b : a));
        truce = [left, middle, right];
        picked.push(...truce);
      }
      for (const c of order) {
        if (picked.length >= need) break;
        if (picked.every((p) => dist([p.x, p.y], [c.x, c.y]) >= minD)) picked.push(c);
      }
      chosen = picked;
    }
    if (chosen.length < need) throw new Error(`not enough ornament spots on tree ${ti}`);
    const fern = chosen.filter((c) => !truce.includes(c));
    return { fern: fern.slice(0, L.ornaments[ti]), truce };
  });
}

const ORNAMENT_COLORS = [BOT.pip.inks[0], BOT.fern.inks[0], BOT.momo.inks[0], BOT.zed.inks[0], BOT.pip.inks[1], BOT.momo.inks[1], BOT.zed.inks[1], INK.gold, INK.red];

// One ornament: a small wire hook in the darker gold (paint; a curl, so it never reads as
// a digit), then the bauble with its cap, drawn and swinging on fx, baked at rest.
function hangOrnament(plan, track, spot, color, travel, budget) {
  const L = plan.layout;
  const r = (L.name === 'S' ? 3.2 : 3.5) + plan.rng() * (L.name === 'S' ? 0.7 : 1.0);
  const hx = spot.x;
  const hy = spot.y;
  const hook = makeStroke(plan, { bot: track.id, color: INK.goldEdge, width: 0.8, parts: [[[[hx + 0.9, hy + 0.2], [hx + 1.1, hy - 0.9], [hx + 0.3, hy - 1.6], [hx - 0.7, hy - 1.3], [hx - 0.9, hy - 0.4], [hx - 0.2, hy + 0.4], [hx, hy + 1.2]], 0.7]] });
  const mv = Math.max(0.12, Math.min(budget - 0.46, travel(track.pos, startOf(hook), 300)));
  track.move(startOf(hook), mv);
  track.draw(hook, 0.14);
  const tDraw = 0.3;
  const pivotY = hy + 1.2;
  const loopPts = [];
  for (let k = 0; k <= 14; k += 1) { const a = -Math.PI / 2 + (k / 14) * TAU; loopPts.push(hx + Math.cos(a) * r * 0.55, pivotY + r + Math.sin(a) * r * 0.55); }
  const t0 = track.t;
  track.path(Float32Array.from(loopPts), tDraw);
  const item = { k: 'swing', t0, tDraw: t0 + tDraw, t1: t0 + tDraw + 1.4, x: hx, y: pivotY, r, color, rim: edgeOf(color, 0.4, 0.9), dir: plan.rng() < 0.5 ? -1 : 1, bot: track.id };
  plan.fx.push(item);
  plan.bakes.push({ k: 'bauble', t: item.t1, x: hx, y: pivotY, r, color, rim: item.rim });
  plan.ornaments.push({ x: hx, y: hy, r, color, bot: track.id, t: t0 });
  return item;
}

function scheduleOrnaments(plan, L, fern, trees, spotsByTree, travel) {
  fern.move(L.spots.fernRest, travel(fern.pos, L.spots.fernRest)).hold(22.0);
  const list = [];
  trees.forEach((tree, ti) => {
    const spots = [...spotsByTree[ti].fern].sort((a, b) => (b.y - a.y) || (a.x - b.x));
    spots.forEach((s) => list.push(s));
  });
  const colors = [...ORNAMENT_COLORS].map((c) => ({ c, r: plan.rng() })).sort((a, b) => a.r - b.r).map((o) => o.c);
  const per = (35.6 - 22.0) / list.length;
  list.forEach((spot, k) => {
    const slot = 22.0 + k * per;
    fern.hold(slot);
    hangOrnament(plan, fern, spot, colors[k % colors.length], travel, per);
    // With time to spare, Fern steps back to admire it (down, and towards the middle,
    // so her label clears the throwers' labels at the sides).
    const spare = slot + per - fern.t;
    if (spare > 0.45) fern.move([fern.pos[0] + (spot.x < L.w / 2 ? 10 : -16), fern.pos[1] + 6], Math.min(0.35, spare * 0.5), 0.05);
  });
  fern.hold(36.0);
}

function truce(plan, L, tr, big, spots, travel) {
  const [pipSpot, momoSpot, zedSpot] = spots;
  const g = L.gather;
  const go = (id, spot, at) => {
    const t = tr[id];
    t.hold(at);
    hangOrnament(plan, t, spot, BOT[id].inks[0], travel, 1.6);
  };
  go('pip', pipSpot, 36.0);
  tr.pip.move(g.pip, travel(tr.pip.pos, g.pip));
  go('zed', zedSpot, 36.6);
  tr.zed.move(g.zed, travel(tr.zed.pos, g.zed));
  go('momo', momoSpot, 37.4);
  // Momo's garland: two shallow swags of dots across the big tree.
  const swags = [];
  const tiers = big.tiers;
  for (const k of [0, 1]) {
    const tier = tiers[k];
    const next = tiers[k + 1];
    const y = next.yb + 6;
    const half = tier.hw * ((y - tier.ya) / (tier.yb - tier.ya)) - 2.5;
    const sag = Math.min(6, half * 0.22);
    const pts = [];
    for (let m = 0; m <= 30; m += 1) {
      const u = m / 30;
      pts.push([lerp(tier.cx - half, tier.cx + half, u), y + 4 * sag * u * (1 - u)]);
    }
    const dots = resample(pts, 7);
    swags.push(k % 2 ? dots.reverse() : dots);
  }
  const dots = swags.flat();
  const t = tr.momo;
  t.hold(t.t + 0.15);
  const per = (43.2 - t.t - 0.3) / dots.length;
  dots.forEach((d, i) => {
    const s = makeStroke(plan, { bot: 'momo', color: INK.garland, width: 3.2, parts: [[[d], 7]] });
    s.p[2] = 3.2;
    const gap = i ? dist(t.pos, d) : 99;
    t.move(d, gap > 12 ? Math.max(per * 0.6, travel(t.pos, d, 300)) : per * 0.55, 0.1);
    t.draw(s, per * 0.45);
  });
  plan.garland = dots.length;
  // Fern watches from the sky beside the tree until the garland is done, so the
  // labels of the two never pile up over the tree; then everyone gathers.
  const f = tr.fern;
  f.move(L.spots.fernWait, travel(f.pos, L.spots.fernWait)).hold(t.t);
}

function star(plan, L, zed, big, travel) {
  const { x: cx, y: cy, r: R } = plan.star;
  const pts = [];
  for (let k = 0; k < 10; k += 1) {
    const a = -Math.PI / 2 + (k / 10) * TAU;
    const rr = k % 2 ? R * 0.45 : R;
    pts.push([cx + Math.cos(a) * rr, cy + Math.sin(a) * rr]);
  }
  const half1 = pts.slice(0, 6);
  const half2 = [...pts.slice(5), pts[0]];
  const a = makeStroke(plan, { bot: 'zed', color: INK.gold, width: 1.8, parts: [[half1, 1.2]] });
  const b = makeStroke(plan, { bot: 'zed', color: INK.gold, width: 1.8, parts: [[half2, 1.2]] });
  const fill = makeStroke(plan, { bot: 'zed', color: INK.gold, width: R * 0.55, parts: [[closeLoop(scaleAbout(pts, cx, cy, 0.5)), 1.2], [[[cx - 0.5, cy], [cx + 0.5, cy]], 1]], edge: 'rgba(184,134,43,.9)', edgePoly: pts });
  zed.hold(43.5);
  zed.move(startOf(a), Math.max(0.3, Math.min(0.5, travel(zed.pos, startOf(a))))).hold(44.0);
  zed.draw(a, 0.45);
  zed.move(startOf(b), 0.1, 0);
  zed.draw(b, 0.45);
  zed.move(startOf(fill), 0.08, 0);
  zed.draw(fill, 0.5);
  plan.fx.push({ k: 'spark', t0: zed.t, t1: zed.t + 2.0, x: cx, y: cy, r: R });
  zed.hold(zed.t + 0.15);
  zed.move(L.gather.zed, travel(zed.pos, L.gather.zed));
}

// ---- Finishing: the global op list, events, sanity ----

function* finish(plan) {
  // Every piece, dry edge and bake as one list ordered by time, ties in creation
  // order: (time in 10 us steps, sequence) packed into one exactly sortable double.
  plan.bakes.sort((a, b) => a.t - b.t);
  let count = plan.bakes.length;
  for (const s of plan.strokes) count += Math.max(1, s.n - 1) + (s.edge ? 1 : 0);
  const key = new Float64Array(count);
  const tA = new Float64Array(count);
  const sA = new Int32Array(count);
  const iA = new Int32Array(count);
  const lane = new Uint8Array(count);
  const LANE = { pip: 0, fern: 1, momo: 2, zed: 3 };
  let q = 0;
  const push = (t, si, pi, ln) => { key[q] = Math.round(t * 1e5) * 16384 + q; tA[q] = t; sA[q] = si; iA[q] = pi; lane[q] = ln; q += 1; };
  plan.strokes.forEach((s, si) => {
    const dur = s.t1 - s.t0;
    const ln = LANE[s.bot];
    if (s.n === 1) push(s.t0, si, 0, ln);
    for (let i = 1; i < s.n; i += 1) push(i === s.n - 1 ? s.t1 : s.t0 + (i / (s.n - 1)) * dur, si, i, ln);
    if (s.edge) push(s.t1, si, -1, ln);
  });
  plan.bakes.forEach((b, bi) => push(b.t, -1 - bi, 0, 4));
  yield;
  // Each bot paints one stroke after another and the bakes are sorted, so the list is
  // a merge of five sorted lanes; a full sort only if a lane were ever out of order.
  yield;
  const lanes = [[], [], [], [], []];
  for (let j = 0; j < count; j += 1) lanes[lane[j]].push(j);
  let sorted = true;
  for (const l of lanes) for (let k = 1; k < l.length; k += 1) if (key[l[k - 1]] >= key[l[k]]) sorted = false;
  yield;
  const order = new Int32Array(count);
  if (sorted) {
    const head = new Int32Array(5);
    const len = lanes.map((l) => l.length);
    for (let j = 0; j < count; j += 1) {
      let best = -1;
      let bestKey = Infinity;
      for (let l = 0; l < 5; l += 1) {
        if (head[l] < len[l]) { const kk = key[lanes[l][head[l]]]; if (kk < bestKey) { bestKey = kk; best = l; } }
      }
      order[j] = lanes[best][head[best]];
      head[best] += 1;
      if ((j & 2047) === 2047) yield;
    }
  } else {
    key.sort();
    for (let j = 0; j < count; j += 1) order[j] = key[j] % 16384;
  }
  plan.opT = new Float64Array(count);
  plan.opS = new Int32Array(count);
  plan.opI = new Int32Array(count);
  for (let j = 0; j < count; j += 1) {
    const o = order[j];
    plan.opT[j] = Math.round(tA[o] * 1e5) / 1e5; // the bucket time: strictly in order
    plan.opS[j] = sA[o];
    plan.opI[j] = iA[o];
  }
  plan.merged = sorted;
  yield;
  plan.points = plan.strokes.reduce((sum, s) => sum + s.n, 0);
  plan.fx.sort((a, b) => a.t0 - b.t0);
  plan.bubbles.sort((a, b) => a.t0 - b.t0);
  for (const id of BOT_IDS) plan.offs[id].sort((a, b) => a.t0 - b.t0);
  delete plan.rng;
  return plan;
}

// The plan's events in time order (throws, landings, puffs, swings, marks, wobbles,
// bubbles, hops, the fade): for tests and tools; the page never needs the list, so it is
// not built with the plan (and stays out of the page's chunk).
export function planEvents(plan) {
  const events = [];
  for (const b of plan.throws) {
    events.push({ t: b.t0, type: 'throw', n: b.n, by: b.by, outcome: b.outcome });
    events.push({ t: b.t1, type: 'land', n: b.n, outcome: b.outcome });
  }
  for (const f of plan.fx) {
    if (f.k === 'puff') events.push({ t: f.t0, type: 'puff', big: f.big });
    if (f.k === 'swing') events.push({ t: f.tDraw, type: 'swing', bot: f.bot });
    if (f.k === 'spark') events.push({ t: f.t0, type: 'sparkle' });
  }
  for (const b of plan.bakes) events.push({ t: b.t, type: b.k === 'bauble' ? 'bake' : 'mark', kind: b.k });
  for (const w of plan.wobbles) events.push({ t: w.t0, type: 'wobble', bot: w.bot });
  for (const b of plan.bubbles) events.push({ t: b.t0, type: 'bubble', bot: b.bot, word: b.word });
  for (const id of BOT_IDS) for (const o of plan.offs[id]) if (o.k === 'hop') events.push({ t: o.t0, type: 'hop', bot: id });
  events.push({ t: FADE_T, type: 'fade' });
  return events.sort((a, b) => a.t - b.t);
}

// ---- Reading the plan at a time ---------------------------------------------------------------

function segAt(segs, t) {
  let lo = 0;
  let hi = segs.length - 1;
  if (t <= segs[0].t0) return segs[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].t0 <= t) lo = mid; else hi = mid - 1;
  }
  return segs[lo];
}

const easeInOut = (u) => (u < 0.5 ? 2 * u * u : 1 - ((-2 * u + 2) ** 2) / 2);

// The bot's cursor tip in stage units at scene time t (offsets included).
export function cursorAt(plan, bot, t, out = [0, 0]) {
  const s = segAt(plan.tracks[bot], t);
  let x;
  let y;
  const u = s.t1 > s.t0 ? clamp((t - s.t0) / (s.t1 - s.t0), 0, 1) : 1;
  if (s.k === 'hold') { x = s.a[0]; y = s.a[1]; }
  else if (s.k === 'move') {
    const e = easeInOut(u);
    const m = 1 - e;
    x = m * m * s.a[0] + 2 * m * e * s.c[0] + e * e * s.b[0];
    y = m * m * s.a[1] + 2 * m * e * s.c[1] + e * e * s.b[1];
  } else if (s.k === 'stroke') {
    const p = s.s.p;
    const idx = u * (s.s.n - 1);
    const i = Math.min(s.s.n - 2, Math.floor(idx));
    if (i < 0) { x = p[0]; y = p[1]; } else {
      const f = idx - i;
      x = p[i * 3] + (p[i * 3 + 3] - p[i * 3]) * f;
      y = p[i * 3 + 1] + (p[i * 3 + 4] - p[i * 3 + 1]) * f;
    }
  } else {
    const p = s.p;
    const idx = u * (s.n - 1);
    const i = Math.min(s.n - 2, Math.floor(idx));
    const f = idx - i;
    x = p[i * 2] + (p[i * 2 + 2] - p[i * 2]) * f;
    y = p[i * 2 + 1] + (p[i * 2 + 3] - p[i * 2 + 1]) * f;
  }
  const offs = plan.offs[bot];
  for (let k = 0; k < offs.length; k += 1) {
    const o = offs[k];
    if (t < o.t0 || t >= o.t1) continue;
    const v = t - o.t0;
    if (o.k === 'wind') {
      const back = v < 0.22 ? smooth(v / 0.22) : 1 - smooth((v - 0.22) / 0.12);
      x -= 6 * o.dir * back;
      y += 4 * back;
    } else if (o.k === 'duck') {
      const d = o.t1 - o.t0;
      y += 14 * (v < 0.12 ? smooth(v / 0.12) : v > d - 0.15 ? smooth((d - v) / 0.15) : 1);
    } else if (o.k === 'hop') {
      y -= o.h * Math.sin((v / (o.t1 - o.t0)) * Math.PI);
    } else if (o.k === 'drift') {
      const ramp = Math.min(1, v / 0.6, (o.t1 - t) / 0.6);
      x += o.ax * Math.sin((v / o.period) * TAU + o.ph) * ramp;
      y += o.ay * Math.sin((v / (o.period * 1.3)) * TAU + o.ph * 1.3) * ramp;
    }
  }
  out[0] = x;
  out[1] = y;
  return out;
}

// Ball centre at time t (and the seam angle), or null when not flying.
export function ballAt(b, t, out = [0, 0, 0]) {
  const s = clamp((t - b.t0) / (b.t1 - b.t0), 0, 1);
  out[0] = b.x0 + (b.x1 - b.x0) * s;
  out[1] = ballY(b, s);
  out[2] = s * TAU * (b.x1 >= b.x0 ? 1 : -1);
  return out;
}

export function swingAngle(item, t) {
  if (t < item.tDraw) return 0;
  const u = clamp((t - item.tDraw) / (item.t1 - item.tDraw), 0, 1);
  return item.dir * (10 * Math.PI / 180) * (1 - u) * (1 - u) * Math.sin(u * TAU * 2.2);
}

// Puff particle k at time t: [x, y, radius, alpha].
export function puffParticle(item, k, t, out = [0, 0, 0, 0]) {
  const v = t - item.t0;
  const life = item.t1 - item.t0;
  const a = -Math.PI / 2 + (hash3(item.seed, k, 1) - 0.5) * Math.PI * 1.5;
  const sp = (30 + hash3(item.seed, k, 2) * 30) * (item.big ? 1.5 : 1) * (item.s || 1);
  out[0] = item.x + Math.cos(a) * sp * v;
  out[1] = item.y + Math.sin(a) * sp * v + 60 * v * v;
  out[2] = (1.5 + hash3(item.seed, k, 3) * 2) * (item.big ? 1.25 : 1) * (item.s || 1);
  out[3] = clamp(1 - v / life, 0, 1);
  return out;
}

// What is alive on the fx layer (and in the bubbles) at t. For tests and seeks.
export function activeAt(plan, t) {
  const fx = plan.fx.filter((f) => t >= f.t0 && t < f.t1);
  return {
    balls: fx.filter((f) => f.k === 'ball').map((b) => ({ ...b, at: ballAt(b, t, [0, 0, 0]) })),
    puffs: fx.filter((f) => f.k === 'puff'),
    swings: fx.filter((f) => f.k === 'swing'),
    sparkles: fx.filter((f) => f.k === 'spark'),
    held: fx.filter((f) => f.k === 'held' || f.k === 'scoop'),
    bubbles: plan.bubbles.filter((b) => t >= b.t0 && t < b.t1),
  };
}

// The tag rectangle model of spec 3.3, in stage units, after holding at the right
// edge: the 18 x 20 arrow from (x - 2, y - 1), the pill from (x + 13, y + 13), its
// width measured per name in the browser (plus a margin; SN5 checks the real ones).
export function tagRects(layout, bot, x, y, right = layout.w) {
  const W = layout.tagW[bot];
  return { arrow: [x - 2, y - 1, 18, 20], pill: [Math.min(x + 13, right - W), y + 13, W, layout.tagH] };
}

// ---- Where the labels go (fixer V1, V3) ---------------------------------------------------------
// A label's pill sits right of its arrow (the homepage look) or, when that would cover
// another bot's label, arrow or bubble (or slide under its own arrow at the box's right
// edge), left of it; a bubble sits above right or above left of its bot. Chosen once per
// plan and box geometry, in box CSS px with the browser's real label sizes, over the whole
// loop in LABEL_DT samples: a live frame, a seek and a replay agree. A pill slides between
// sides over LABEL_SLIDE s, finished before the clash it avoids (each sample's cost looks
// that far ahead). Both ends of the loop (the bots at home) use the same sides.
//
// geo: { scale, offX, offY, left, right, top, bottom, pillW: [per BOT_IDS], pillH,
//        bubbleW: { word: width }, bubbleH }
export const LABEL_DT = 0.1;
export const LABEL_SLIDE = 0.3;

// The pill rect [x, y, w, h] for a cursor tip at (x, y). `h` runs from 0 (right of the
// arrow, the homepage look) through 0.5 (centred on the arrow) to 1 (left of it), `v` from
// 0 (below the tip) to 1 (above it); in between the pill slides. Held inside the stage.
export function pillRect(geo, i, x, y, h, v, out = [0, 0, 0, 0]) {
  const W = geo.pillW[i];
  const r = Math.max(geo.left + 2, Math.min(x + 13, geo.right - 2 - W));
  const l = Math.min(geo.right - 2 - W, Math.max(x - 2 - W, geo.left + 2));
  const under = 1 - Math.abs(2 * h - 1);
  const below = y + 13 + 8 * under;
  const above = y - 4 - geo.pillH;
  out[0] = r + (l - r) * h;
  out[1] = Math.max(geo.top + 1, Math.min(below + (above - below) * v, geo.bottom - 1 - geo.pillH));
  out[2] = W;
  out[3] = geo.pillH;
  return out;
}

// A bubble's rect for a cursor tip at (x, y): above right (side 0) or above left (1).
export function bubbleRect(geo, w, x, y, side, out = [0, 0, 0, 0]) {
  const bx = side ? x + 4 - w : x + 4;
  out[0] = Math.max(geo.left + 2, Math.min(geo.right - w - 2, bx));
  out[1] = Math.max(geo.top + 2, y - 24);
  out[2] = w;
  out[3] = geo.bubbleH;
  return out;
}

// [h, v] of each place a pill can take, and what it costs to use it (the homepage look,
// right and below, wins a tie).
export const LABEL_SIDES = Object.freeze([[0, 0], [1, 0], [0.5, 0], [0, 1], [1, 1]]);
const SIDES = LABEL_SIDES;
const SIDE_COST = [0, 40, 160, 260, 300];

// The placement, all at once (tests); the page runs placeSteps in idle slices.
export function placeLabels(plan, geo) {
  return drain(placeSteps(plan, geo));
}

export function* placeSteps(plan, geo) {
  const n = Math.round(LOOP_S / LABEL_DT);
  const B = BOT_IDS.length;
  const NS = SIDES.length;
  const LOOK = Math.round(LABEL_SLIDE / LABEL_DT);
  const SWITCH = 900; // a switch costs about as much as half a pill covered for one sample
  const xs = new Float32Array(B * n);
  const ys = new Float32Array(B * n);
  const tmp = [0, 0];
  for (let i = 0; i < B; i += 1) {
    for (let k = 0; k < n; k += 1) {
      cursorAt(plan, BOT_IDS[i], k * LABEL_DT, tmp);
      xs[i * n + k] = geo.offX + tmp[0] * geo.scale;
      ys[i * n + k] = geo.offY + tmp[1] * geo.scale;
    }
    yield;
  }
  // Every pill rect for every bot, place and sample, and every arrow rect: [x0, y0, x1, y1].
  const pr = new Float32Array(B * NS * n * 4);
  const ar = new Float32Array(B * n * 4);
  const P = [0, 0, 0, 0];
  for (let i = 0; i < B; i += 1) {
    for (let k = 0; k < n; k += 1) {
      const x = xs[i * n + k];
      const y = ys[i * n + k];
      const a = (i * n + k) * 4;
      ar[a] = x - 1; ar[a + 1] = y - 1; ar[a + 2] = x + 16; ar[a + 3] = y + 19;
      for (let s = 0; s < NS; s += 1) {
        pillRect(geo, i, x, y, SIDES[s][0], SIDES[s][1], P);
        const o = ((i * NS + s) * n + k) * 4;
        pr[o] = P[0]; pr[o + 1] = P[1]; pr[o + 2] = P[0] + P[2]; pr[o + 3] = P[1] + P[3];
      }
    }
    yield;
  }
  const sides = BOT_IDS.map(() => new Uint8Array(n));
  // Bubbles: their rects for both sides at every sample of their life, [x0, y0, x1, y1].
  const bubbles = plan.bubbles.map((bb) => {
    const i = BOT_IDS.indexOf(bb.bot);
    const k0 = Math.ceil(bb.t0 / LABEL_DT - 1e-9);
    const k1 = Math.min(n - 1, Math.ceil(bb.t1 / LABEL_DT - 1e-9) - 1);
    const w = geo.bubbleW[bb.word] || 60;
    const rect = [new Float32Array(Math.max(0, k1 - k0 + 1) * 4), new Float32Array(Math.max(0, k1 - k0 + 1) * 4)];
    for (let side = 0; side < 2; side += 1) {
      for (let k = k0; k <= k1; k += 1) {
        bubbleRect(geo, w, xs[i * n + k], ys[i * n + k], side, P);
        const o = (k - k0) * 4;
        rect[side][o] = P[0]; rect[side][o + 1] = P[1]; rect[side][o + 2] = P[0] + P[2]; rect[side][o + 3] = P[1] + P[3];
      }
    }
    return { i, k0, k1, rect, side: 0 };
  });
  // The bubbles alive at each sample (most samples have none).
  const alive = Array.from({ length: n }, () => []);
  for (const bb of bubbles) for (let k = bb.k0; k <= bb.k1; k += 1) alive[k].push(bb);
  // Overlap of rect a (in array A at offset oa) and b; `hard` is added for a real one.
  const clash = (A, oa, Bq, ob, hard) => {
    const w = Math.min(A[oa + 2], Bq[ob + 2]) - Math.max(A[oa], Bq[ob]);
    if (w <= 0) return 0;
    const h = Math.min(A[oa + 3], Bq[ob + 3]) - Math.max(A[oa + 1], Bq[ob + 1]);
    if (h <= 0) return 0;
    return w * h + (w > 2 && h > 2 ? hard : 0);
  };
  const pillAt = (i, s, k) => ((i * NS + s) * n + k) * 4;
  // What bot i's pill in place s at sample k runs into (the others where they are now).
  const pillCost = (i, s, k) => {
    const o = pillAt(i, s, k);
    let c = SIDE_COST[s] + 0.8 * clash(pr, o, ar, (i * n + k) * 4, 0); // under its own arrow at an edge
    for (let j = 0; j < B; j += 1) {
      if (j === i) continue;
      c += clash(pr, o, pr, pillAt(j, sides[j][k], k), 500);
      c += 0.5 * clash(pr, o, ar, (j * n + k) * 4, 600);
    }
    const here = alive[k];
    for (let q = 0; q < here.length; q += 1) { const bb = here[q]; c += clash(pr, o, bb.rect[bb.side], (k - bb.k0) * 4, 500); } // its own bubble too
    return c;
  };
  // At home (sample 0, which is also where the loop ends): the least covered combination.
  const homeSide = BOT_IDS.map(() => 0);
  {
    let best = Infinity;
    let pick = 0;
    for (let m = 0; m < NS ** B; m += 1) {
      for (let i = 0, v = m; i < B; i += 1, v = Math.floor(v / NS)) sides[i][0] = v % NS;
      let c = 0;
      for (let i = 0; i < B; i += 1) c += pillCost(i, sides[i][0], 0);
      if (c < best - 1e-6) { best = c; pick = m; }
    }
    for (let i = 0, v = pick; i < B; i += 1, v = Math.floor(v / NS)) { homeSide[i] = v % NS; sides[i].fill(homeSide[i]); }
  }
  yield;
  // Each bot in turn, the others fixed: the cheapest sequence of places (Viterbi, a cost
  // per switch), with each sample's cost looking LABEL_SLIDE ahead and both ends at home.
  const raw = SIDES.map(() => new Float32Array(n));
  const cost = SIDES.map(() => new Float32Array(n));
  const from = SIDES.map(() => new Uint8Array(n));
  const acc = new Float64Array(NS);
  const next = new Float64Array(NS);
  const solveBot = (i) => {
    for (let s = 0; s < NS; s += 1) for (let k = 0; k < n; k += 1) raw[s][k] = pillCost(i, s, k);
    for (let s = 0; s < NS; s += 1) {
      for (let k = 0; k < n; k += 1) {
        let m = raw[s][k];
        for (let d = 1; d <= LOOK && k + d < n; d += 1) if (raw[s][k + d] > m) m = raw[s][k + d];
        cost[s][k] = m;
      }
    }
    const h = homeSide[i];
    for (let s = 0; s < NS; s += 1) acc[s] = s === h ? cost[s][0] : Infinity;
    for (let k = 1; k < n; k += 1) {
      for (let s = 0; s < NS; s += 1) {
        let best = acc[s];
        let bi = s;
        for (let q = 0; q < NS; q += 1) if (q !== s && acc[q] + SWITCH < best) { best = acc[q] + SWITCH; bi = q; }
        from[s][k] = bi;
        next[s] = best + cost[s][k];
      }
      for (let s = 0; s < NS; s += 1) acc[s] = next[s];
    }
    let s = h;
    for (let k = n - 1; k >= 0; k -= 1) { sides[i][k] = s; if (k) s = from[s][k]; }
  };
  // Each bubble on the side where it covers the least: labels, arrows (its own most),
  // other bubbles.
  const solveBubbles = () => {
    for (const bb of bubbles) {
      let best = Infinity;
      for (let side = 0; side < 2; side += 1) {
        const R = bb.rect[side];
        let c = side ? 40 : 0;
        for (let k = bb.k0; k <= bb.k1; k += 1) {
          const o = (k - bb.k0) * 4;
          for (let j = 0; j < B; j += 1) {
            c += clash(R, o, pr, pillAt(j, sides[j][k], k), 500);
            c += (j === bb.i ? 1.5 : 1) * clash(R, o, ar, (j * n + k) * 4, 0);
          }
          for (const ob of alive[k]) if (ob !== bb) c += clash(R, o, ob.rect[ob.side], (k - ob.k0) * 4, 500);
        }
        if (c < best) { best = c; bb.side = side; }
      }
    }
  };
  for (let round = 0; round < 3; round += 1) {
    for (let i = 0; i < B; i += 1) { solveBot(i); yield; }
    solveBubbles();
  }
  for (let i = 0; i < B; i += 1) { solveBot(i); yield; }
  // Per bot: the place at the start and every switch after it (time, new place).
  const switches = sides.map((sd) => {
    const at = [];
    const to = [];
    for (let k = 1; k < n; k += 1) if (sd[k] !== sd[k - 1]) { at.push(k * LABEL_DT); to.push(sd[k]); }
    return { start: sd[0], at: Float64Array.from(at), to: Uint8Array.from(to) };
  });
  return { switches, bubbleSide: bubbles.map((bb) => bb.side) };
}

// Where bot i's pill is at time t, as [h, v] for pillRect (sliding between places).
export function pillSide(placed, i, t, out = [0, 0]) {
  const sw = placed.switches[i];
  const at = sw.at;
  let lo = 0;
  let hi = at.length - 1;
  if (hi < 0 || t < at[0]) { out[0] = SIDES[sw.start][0]; out[1] = SIDES[sw.start][1]; return out; }
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (at[mid] <= t) lo = mid; else hi = mid - 1; }
  const a = SIDES[lo ? sw.to[lo - 1] : sw.start];
  const b = SIDES[sw.to[lo]];
  const u = smooth(clamp((t - at[lo]) / LABEL_SLIDE, 0, 1));
  out[0] = a[0] + (b[0] - a[0]) * u;
  out[1] = a[1] + (b[1] - a[1]) * u;
  return out;
}
