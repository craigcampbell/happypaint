// What the paint bots draw, and how their pen moves.
//
// Everything a bot draws is hand-authored here plus seeded randomness: line
// doodles for quiet rooms, scribbles for a Messy Bots round, and the pacing
// that makes a stroke look drawn rather than printed. No model, no text, no
// fills. Pure functions only: no room state, no timers, no canvas.
//
// A shape is a list of strokes. A stroke is a list of pen nodes
// { x, y, ox, oy } in a unit box (0..1, y down); (ox, oy) is the outgoing
// curve handle and the incoming one mirrors it, exactly the pen path tool's
// node (src/utils/penPath.js). placeStrokes maps a shape into a world box and
// samples it into ordinary brush points.

import { samplePenPath } from '../src/utils/penPath.js';

// The compact inline dabs the bots send. Each is the brush's own authoring
// dab: the client's normalizeInlineDab turns it into exactly what
// getAuthoringDab(brush) gives (test/bot-doodles.test.mjs pins that).
export const BOT_DABS = {
  marker: { spacing: 0.1, minSize: 0.22, flow: 1, shape: 'round', blend: 'multiply' },
  crayon: { spacing: 0.14, minSize: 0.25, flow: 0.85, shape: 'wax', scatter: 0.08, rotJitter: 0.25, aspect: 1.05, aspectJitter: 0.25, grain: 0.22 },
  paint: { spacing: 0.12, minSize: 0.2, flow: 0.9, shape: 'softOval', aspect: 1.6, rotJitter: 0.3, mixModel: 'vivid', mix: 0.15, pickup: 0.3, drag: 0.15 },
  pencil: { spacing: 0.16, minSize: 0.12, flow: 0.72, shape: 'graphite', scatter: 0.05, aspect: 1.15, grain: 0.14, blend: 'multiply' },
};

// Mess is always one of these cool colours: slime green, purple, blue-grey.
// Never a bot's own ink, and none of them reads as skin to the image check.
export const MESS_INKS = ['#7ed957', '#8f5bf0', '#6b7c93'];

// World px between sampled points.
export const DOODLE_SPACING = 7;
export const MESS_SPACING = 9;

// Pen speeds in world px per ms.
export const SPEEDS = { doodle: 1.3, mess: 1.9, helper: 1.1, sweep: 2.4, travel: 2.6 };

// Box sizes in world px.
export const DOODLE_BOX = { min: 220, max: 420 };
// The widest turn (radians, either way) a doodle may be given when it is placed.
export const DOODLE_MAX_ROT = 0.14;
export const WANDER_BOX = { w: 600, h: 350 };
export const MESS_BOX = { minW: 400, maxW: 480, minH: 300, maxH: 360 };

/** The seeded random source the homepage bots use (mulberry32, JamPoster.jsx). */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- Building shapes in the unit box -----------------------------------------

const TAU = Math.PI * 2;

function node(x, y, ox = 0, oy = 0) {
  return { x, y, ox, oy };
}

// Sharp corners through [x, y] pairs.
function corners(points) {
  return points.map(([x, y]) => node(x, y));
}

// A smooth curve through [x, y] pairs: each handle follows its neighbours.
function smooth(points, { closed = false, tension = 1 / 6 } = {}) {
  const count = points.length;
  return points.map(([x, y], index) => {
    const before = points[closed ? (index - 1 + count) % count : Math.max(0, index - 1)];
    const after = points[closed ? (index + 1) % count : Math.min(count - 1, index + 1)];
    return node(x, y, (after[0] - before[0]) * tension, (after[1] - before[1]) * tension);
  });
}

// A closed oval as eight smooth nodes.
function ring(cx, cy, rx, ry, start = 0) {
  const points = [];
  for (let i = 0; i < 8; i += 1) {
    const angle = start + (TAU * i) / 8;
    points.push([cx + Math.cos(angle) * rx, cy + Math.sin(angle) * ry]);
  }
  return smooth(points, { closed: true, tension: 0.1875 });
}

// Nudge every node a little, so no two doodles are the same.
function wobble(rnd, nodes, amount = 0.024) {
  return nodes.map((n) => node(n.x + (rnd() - 0.5) * amount, n.y + (rnd() - 0.5) * amount, n.ox, n.oy));
}

function line(nodes, ink, { closed = false, taper = !closed } = {}) {
  return { nodes, closed, taper, ink };
}

// ---- Doodles ------------------------------------------------------------------
//
// Rules every doodle keeps (test/bot-doodles.test.mjs checks them for 50 seeds
// each):
//   - line work only: no fills, no hatching, no scanning back and forth;
//   - strokes of one doodle never come near each other, endpoints included
//     (the grid cannot stop a bot painting over its own earlier stroke, so the
//     shapes themselves must not);
//   - a stroke never crosses itself; a closed outline meets only its own start;
//   - everything stays inside the unit box, with room for a small rotation.

export const DOODLES = {
  // A five-pointed star as its ten-corner outline (not a crossed pentagram).
  star(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const inner = 0.18 + rnd() * 0.03;
    const points = [];
    for (let i = 0; i < 10; i += 1) {
      const radius = i % 2 === 0 ? 0.42 : inner;
      const angle = -Math.PI / 2 + (TAU * i) / 10;
      points.push([0.5 + Math.cos(angle) * radius, 0.53 + Math.sin(angle) * radius]);
    }
    return [line(wobble(rnd, corners(points)), ink, { closed: true })];
  },

  heart(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const nodes = [
      node(0.5, 0.86),
      node(0.13, 0.42, 0, -0.17),
      node(0.32, 0.19, 0.1, 0),
      node(0.5, 0.34),
      node(0.68, 0.19, 0.1, 0),
      node(0.87, 0.42, 0, 0.17),
    ];
    return [line(wobble(rnd, nodes, 0.02), ink, { closed: true })];
  },

  // A round face, two eyes and a smile, each well clear of the others.
  smiley(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const eyeY = 0.33 + rnd() * 0.01;
    const smile = 0.71 + rnd() * 0.02;
    return [
      line(wobble(rnd, ring(0.5, 0.5, 0.44, 0.44, rnd() * TAU), 0.012), ink, { closed: true }),
      line(corners([[0.37, eyeY], [0.37, eyeY + 0.06]]), 1 - ink),
      line(corners([[0.63, eyeY], [0.63, eyeY + 0.06]]), 1 - ink),
      line(smooth([[0.33, 0.62], [0.41, smile - 0.02], [0.5, smile], [0.59, smile - 0.02], [0.67, 0.62]]), 1 - ink),
    ];
  },

  // A small disc with eight rays that stop well short of it. The rays are
  // long enough to read as lines: at 0.38 to 0.46 of the box they were 16 to
  // 25 px, no longer than the brush is wide, and looked like dabs.
  sun(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const turn = rnd() * TAU;
    const strokes = [line(wobble(rnd, ring(0.5, 0.5, 0.13, 0.13, turn), 0.01), ink, { closed: true })];
    for (let i = 0; i < 8; i += 1) {
      const angle = turn + (TAU * i) / 8;
      const from = 0.31;
      const to = 0.455 + rnd() * 0.01;
      strokes.push(line(corners([
        [0.5 + Math.cos(angle) * from, 0.5 + Math.sin(angle) * from],
        [0.5 + Math.cos(angle) * to, 0.5 + Math.sin(angle) * to],
      ]), ink));
    }
    return strokes;
  },

  spiral(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const turns = 1.2 + rnd() * 0.15;
    const direction = rnd() < 0.5 ? 1 : -1;
    const start = rnd() * TAU;
    const points = [];
    const steps = Math.round(turns * 10);
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const radius = 0.08 + 0.38 * t;
      const angle = start + direction * turns * TAU * t;
      points.push([0.5 + Math.cos(angle) * radius, 0.5 + Math.sin(angle) * radius]);
    }
    return [line(smooth(points), ink)];
  },

  // A flat-bottomed outline with rounded bumps.
  cloud(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const nodes = [
      node(0.22, 0.78),
      node(0.1, 0.61, 0, -0.1),
      node(0.23, 0.44),
      node(0.36, 0.2, 0.1, -0.02),
      node(0.52, 0.33),
      node(0.68, 0.19, 0.1, 0.02),
      node(0.79, 0.46),
      node(0.9, 0.62, 0, 0.1),
      node(0.78, 0.78),
    ];
    return [line(wobble(rnd, nodes, 0.016), ink, { closed: true })];
  },

  squiggle(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const humps = 3;
    const height = 0.2 + rnd() * 0.07;
    const points = [];
    for (let i = 0; i <= humps; i += 1) {
      const x = 0.1 + (0.8 * i) / humps;
      points.push([x, 0.5 + (i % 2 === 0 ? -height : height)]);
    }
    return [line(wobble(rnd, smooth(points, { tension: 0.22 })), ink)];
  },

  // Five petals as one closed outline.
  flower(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const petals = 5;
    const start = rnd() * TAU;
    const points = [];
    for (let i = 0; i < petals; i += 1) {
      const angle = start + (TAU * i) / petals;
      // Two nodes round the tip of each petal, one in the dip before the next.
      for (const [offset, radius] of [[-0.21, 0.42], [0.21, 0.42], [TAU / petals / 2, 0.19]]) {
        points.push([0.5 + Math.cos(angle + offset) * radius, 0.5 + Math.sin(angle + offset) * radius]);
      }
    }
    return [line(smooth(points, { closed: true, tension: 0.2 }), ink, { closed: true })];
  },

  // Walls and roof as one continuous outline, with a window well inside.
  house(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const peak = 0.14 + rnd() * 0.03;
    const outline = corners([[0.14, 0.9], [0.14, 0.5], [0.5, peak], [0.86, 0.5], [0.86, 0.9]]);
    const window = corners([[0.46, 0.57], [0.54, 0.57], [0.54, 0.65], [0.46, 0.65]]);
    return [
      line(wobble(rnd, outline, 0.016), ink, { closed: true }),
      line(window, 1 - ink, { closed: true }),
    ];
  },

  // One stroke: round the balloon, then down the string. The knot is left a
  // little open so the stroke never meets itself.
  balloon(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const sway = (rnd() - 0.5) * 0.12;
    const nodes = [
      node(0.47, 0.64, -0.1, -0.03),
      node(0.25, 0.37, 0, -0.14),
      node(0.5, 0.11, 0.14, 0),
      node(0.75, 0.37, 0, 0.14),
      node(0.53, 0.64, -0.05, 0.05),
      node(0.5 + sway, 0.78, 0, 0.06),
      node(0.5 - sway, 0.92, 0, 0.04),
    ];
    return [line(wobble(rnd, nodes, 0.012), ink)];
  },

  // A head with two pointed ears, and two eyes.
  cat(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const outline = [
      node(0.15, 0.44),
      node(0.17, 0.12),
      node(0.37, 0.25),
      node(0.5, 0.23, 0.05, 0),
      node(0.63, 0.25),
      node(0.83, 0.12),
      node(0.85, 0.44),
      node(0.83, 0.68, -0.03, 0.1),
      node(0.5, 0.9, -0.14, 0),
      node(0.17, 0.68, -0.03, -0.1),
    ];
    const eyeY = 0.5 + rnd() * 0.01;
    return [
      line(wobble(rnd, outline, 0.012), ink, { closed: true }),
      line(corners([[0.38, eyeY], [0.38, eyeY + 0.06]]), 1 - ink),
      line(corners([[0.62, eyeY], [0.62, eyeY + 0.06]]), 1 - ink),
    ];
  },

  bolt(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const outline = corners([
      [0.62, 0.08], [0.16, 0.57], [0.43, 0.57], [0.3, 0.92], [0.84, 0.4], [0.57, 0.4], [0.76, 0.08],
    ]);
    return [line(wobble(rnd, outline, 0.012), ink, { closed: true })];
  },

  moon(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const flip = rnd() < 0.5 ? 1 : -1;
    const x = (value) => 0.5 + flip * (value - 0.5);
    const nodes = [
      node(x(0.72), 0.1),
      node(x(0.12), 0.5, 0, 0.3),
      node(x(0.72), 0.9),
      node(x(0.46), 0.5, 0, -0.2),
    ];
    return [line(wobble(rnd, nodes, 0.016), ink, { closed: true })];
  },

  leaf(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const nodes = [
      node(0.13, 0.87),
      node(0.3, 0.32, 0.14, -0.14),
      node(0.87, 0.13),
      node(0.68, 0.7, -0.14, 0.14),
    ];
    return [line(wobble(rnd, nodes, 0.016), ink, { closed: true })];
  },

  // A range of peaks drawn as one zigzag line.
  mountains(rnd) {
    const ink = rnd() < 0.5 ? 0 : 1;
    const points = [[0.08, 0.8], [0.3, 0.34 + rnd() * 0.06], [0.47, 0.6], [0.68, 0.18 + rnd() * 0.06], [0.92, 0.8]];
    return [line(wobble(rnd, corners(points), 0.016), ink)];
  },
};

// ---- Mess ----------------------------------------------------------------------
//
// One stroke each. A scribble may loop over itself: a stroke is built in one
// buffer and lands once, so its loops cover nothing that was there before it.

// Stretch [x, y] pairs so they reach from edge to edge of the unit box, less
// a small margin. A scribble that fills its box is as large on a phone as the
// box allows: on a 375 px screen the play area is drawn at a fifth of its
// size, and a scribble that used two thirds of its box was under 70 px there.
const MESS_MARGIN = 0.03;

function fillBox(points, margin = MESS_MARGIN) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [x, y] of points) {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const sx = x1 > x0 ? (1 - 2 * margin) / (x1 - x0) : 1;
  const sy = y1 > y0 ? (1 - 2 * margin) / (y1 - y0) : 1;
  return points.map(([x, y]) => [margin + (x - x0) * sx, margin + (y - y0) * sy]);
}

function scribble(points, tension = 1 / 6) {
  return [{ nodes: smooth(fillBox(points), { tension }), closed: false, taper: false }];
}

export const MESSES = {
  // Loops rolling along a wavy line.
  coil(rnd) {
    const loops = 6 + Math.floor(rnd() * 2);
    const phase = rnd() * TAU;
    const waves = 0.8 + rnd() * 0.6;
    const flip = rnd() < 0.5 ? 1 : -1;
    const points = [];
    const steps = loops * 10;
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const angle = t * loops * TAU;
      const axis = 0.5 + 0.13 * Math.sin(phase + t * waves * TAU);
      points.push([
        0.5 + flip * (-0.33 + 0.66 * t + 0.1 * Math.sin(angle)),
        axis + 0.22 * Math.cos(angle),
      ]);
    }
    return scribble(points);
  },

  // Smooth loops thrown about inside a blob.
  tangle(rnd) {
    const points = [];
    let angle = rnd() * TAU;
    for (let i = 0; i < 13; i += 1) {
      const radius = 0.16 + rnd() * 0.24;
      points.push([0.5 + Math.cos(angle) * radius * 1.05, 0.5 + Math.sin(angle) * radius]);
      angle += 1.9 + rnd() * 1.5;
    }
    return scribble(points, 0.2);
  },

  // A wobbly spiral.
  swirl(rnd) {
    const turns = 3.3 + rnd() * 0.5;
    const direction = rnd() < 0.5 ? 1 : -1;
    const start = rnd() * TAU;
    const wobbles = Math.round(turns * (4.3 + rnd()));
    const points = [];
    const steps = Math.round(turns * 20);
    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const angle = start + direction * turns * TAU * t;
      const radius = 0.05 + 0.35 * t + (0.02 + 0.035 * t) * Math.sin(t * wobbles * TAU);
      points.push([0.5 + Math.cos(angle) * radius, 0.5 + Math.sin(angle) * radius]);
    }
    return scribble(points);
  },

  // A spiky star-burst outline.
  splat(rnd) {
    const spikes = 11 + Math.floor(rnd() * 3);
    const start = rnd() * TAU;
    const points = [];
    for (let i = 0; i <= spikes * 2; i += 1) {
      const out = i % 2 === 0;
      const radius = out ? 0.38 + rnd() * 0.07 : 0.12 + rnd() * 0.08;
      const angle = start + (TAU * i) / (spikes * 2);
      points.push([0.5 + Math.cos(angle) * radius, 0.5 + Math.sin(angle) * radius]);
    }
    return [{ nodes: corners(fillBox(points)), closed: false, taper: false }];
  },
};

// ---- Placing a shape on the page -----------------------------------------------

// The sampler keeps every node exactly, so an evenly spaced point can land a
// fraction of a pixel before one. Drop such a point: the pair would make a
// tiny hook at every corner.
function tidy(points) {
  const out = [];
  for (let i = 0; i < points.length; i += 1) {
    const next = points[i + 1];
    if (i > 0 && next && Math.hypot(next.x - points[i].x, next.y - points[i].y) < 2) {
      continue;
    }
    out.push(points[i]);
  }
  return out;
}

/**
 * Map unit-box strokes into a world box { x, y, w, h } and sample them into
 * brush points: [{ points: [{ x, y, pressure }], closed, taper, ink }].
 * `rot` turns the whole shape about the middle of the box (radians; the
 * doodles leave room for DOODLE_MAX_ROT either way). Every point is kept
 * inside the box and on a quarter pixel.
 */
export function placeStrokes(strokes, box, { spacing = DOODLE_SPACING, rot = 0 } = {}) {
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const minX = Math.ceil(box.x * 4) / 4;
  const minY = Math.ceil(box.y * 4) / 4;
  const maxX = Math.floor((box.x + box.w) * 4) / 4;
  const maxY = Math.floor((box.y + box.h) * 4) / 4;
  const placed = [];
  for (const stroke of strokes) {
    const nodes = stroke.nodes.map((n) => {
      const dx = n.x - 0.5;
      const dy = n.y - 0.5;
      return {
        x: box.x + (0.5 + dx * cos - dy * sin) * box.w,
        y: box.y + (0.5 + dx * sin + dy * cos) * box.h,
        ox: (n.ox * cos - n.oy * sin) * box.w,
        oy: (n.ox * sin + n.oy * cos) * box.h,
      };
    });
    const closed = stroke.closed === true;
    const taper = stroke.taper === true;
    const points = tidy(samplePenPath(nodes, { closed, taper, spacing }).map((point) => ({
      x: Math.min(maxX, Math.max(minX, point.x)),
      y: Math.min(maxY, Math.max(minY, point.y)),
      pressure: point.pressure,
    })));
    if (points.length >= 2) {
      placed.push({ points, closed, taper, ink: stroke.ink === 1 ? 1 : 0 });
    }
  }
  return placed;
}

function segmentsCross(a, b, c, d) {
  const cross = (p, q, r) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/**
 * A meandering line through free space, already in world px:
 * [{ points, closed: false, taper: true, ink }], or [] when there is no room
 * for one. `isFree(x, y)` says whether a bot may put its pen there; `box` is
 * the area to stay inside. The line never crosses or doubles back on itself.
 */
export function wanderLine(rnd, isFree, box) {
  const margin = 24;
  const inside = (x, y) => x >= box.x + margin && x <= box.x + box.w - margin
    && y >= box.y + margin && y <= box.y + box.h - margin;
  const usable = (x, y) => inside(x, y) && isFree(x, y) === true;
  let start = null;
  for (let attempt = 0; attempt < 12 && !start; attempt += 1) {
    const x = box.x + margin + rnd() * (box.w - margin * 2);
    const y = box.y + margin + rnd() * (box.h - margin * 2);
    if (usable(x, y)) {
      start = { x, y };
    }
  }
  if (!start) {
    return [];
  }
  const path = [start];
  const target = 520 + rnd() * 380;
  const clearance = 46; // more than 1.6 widths of the widest doodle brush
  // Set off towards the middle of the box, give or take.
  let heading = Math.atan2(box.y + box.h / 2 - start.y, box.x + box.w / 2 - start.x) + (rnd() - 0.5) * 1.6;
  let drift = (rnd() - 0.5) * 0.5;
  let length = 0;
  while (length < target && path.length < 40) {
    const from = path[path.length - 1];
    let next = null;
    for (let attempt = 0; attempt < 16 && !next; attempt += 1) {
      // Gentle bends first; turn harder only when the way ahead is blocked.
      const turn = drift + (rnd() - 0.5) * (0.5 + attempt * 0.3);
      const step = 30 + rnd() * 12;
      const angle = heading + turn;
      const x = from.x + Math.cos(angle) * step;
      const y = from.y + Math.sin(angle) * step;
      const midX = (from.x + x) / 2;
      const midY = (from.y + y) / 2;
      if (!usable(x, y) || !usable(midX, midY)) {
        continue;
      }
      let clear = true;
      for (let i = 0; i < path.length - 2 && clear; i += 1) {
        const earlier = path[i];
        if (Math.hypot(earlier.x - x, earlier.y - y) < clearance || Math.hypot(earlier.x - midX, earlier.y - midY) < clearance) {
          clear = false;
        } else if (i + 1 < path.length - 1 && segmentsCross(earlier, path[i + 1], from, { x, y })) {
          clear = false;
        }
      }
      if (clear) {
        next = { x, y, angle, step };
      }
    }
    if (!next) {
      break;
    }
    path.push({ x: next.x, y: next.y });
    heading = next.angle;
    length += next.step;
    if (rnd() < 0.2) {
      drift = (rnd() - 0.5) * 0.5;
    }
  }
  if (length < 150) {
    return [];
  }
  const nodes = smooth(path.map((point) => [point.x, point.y]));
  const points = tidy(samplePenPath(nodes, { closed: false, taper: true, spacing: DOODLE_SPACING }));
  return [{ points, closed: false, taper: true, ink: rnd() < 0.5 ? 0 : 1 }];
}

// ---- Pacing ---------------------------------------------------------------------

/**
 * Give every point a time `t` in ms from the start of the stroke, as a hand
 * would draw it at `speed` world px per ms: the pen eases in and out over the
 * first and last quarter of the line (at most 140 px) and slows in tight
 * bends. Returns { points: [{ x, y, pressure, t }], durationMs, length }.
 */
export function timeStroke(points, speed) {
  const count = points.length;
  const steps = new Array(Math.max(0, count - 1));
  let length = 0;
  for (let i = 1; i < count; i += 1) {
    steps[i - 1] = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    length += steps[i - 1];
  }
  const ramp = Math.min(length * 0.25, 140);
  const base = speed > 0 ? speed : SPEEDS.doodle;
  // How sharply the path turns at each point, in radians.
  const turnAt = (index) => {
    if (index <= 0 || index >= count - 1 || steps[index - 1] === 0 || steps[index] === 0) {
      return 0;
    }
    const ax = points[index].x - points[index - 1].x;
    const ay = points[index].y - points[index - 1].y;
    const bx = points[index + 1].x - points[index].x;
    const by = points[index + 1].y - points[index].y;
    return Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
  };
  const timed = [];
  let t = 0;
  let travelled = 0;
  for (let i = 0; i < count; i += 1) {
    if (i > 0) {
      const step = steps[i - 1];
      const middle = travelled + step / 2;
      const edge = Math.min(middle, length - middle);
      const ease = ramp > 0 && edge < ramp ? 0.45 + 0.55 * (edge / ramp) : 1;
      const curve = 1 / (1 + 2.2 * Math.max(turnAt(i - 1), turnAt(i)));
      // Never two points at the same instant, and never a long freeze.
      t += Math.min(400, Math.max(1, step / (base * ease * curve)));
      travelled += step;
    }
    timed.push({ x: points[i].x, y: points[i].y, pressure: points[i].pressure, t: Math.round(t * 10) / 10 });
  }
  return { points: timed, durationMs: count > 0 ? timed[count - 1].t : 0, length };
}

// ---- Brushes ----------------------------------------------------------------------

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/**
 * The full settings object a bot op carries. Paint brushes are v3 with their
 * inline dab; the eraser has no `v` and no `dab` (it always takes the direct
 * path on every client). `seed` is always an integer: the checkpoint builder
 * refuses unseeded strokes.
 */
export function brushSettings(brush, color, size, seed) {
  const safeSeed = Math.floor(Math.abs(Number(seed) || 0)) % 2147483648;
  const safeSize = Math.min(160, Math.max(1, Number(size) || 24));
  if (brush === 'eraser') {
    return { brush: 'eraser', color: '#000000', size: safeSize, opacity: 1, variation: 0, seed: safeSeed };
  }
  if (!Object.hasOwn(BOT_DABS, brush)) {
    throw new RangeError(`bots do not paint with "${brush}"`);
  }
  if (typeof color !== 'string' || !HEX_COLOR.test(color)) {
    throw new RangeError('bot colours are #rrggbb');
  }
  return {
    brush,
    color: color.toLowerCase(),
    size: safeSize,
    opacity: 1,
    variation: 0,
    seed: safeSeed,
    v: 3,
    dab: BOT_DABS[brush],
  };
}

/**
 * Brush and size for a doodle in a square box of `boxSize` world px: marker
 * (7 in 10) size 14 to 20, or crayon size 16 to 22, thicker in a bigger box so
 * a small doodle is not drawn with a fat line.
 */
export function doodleBrush(rnd, boxSize) {
  const grow = Math.min(1, Math.max(0, (boxSize - DOODLE_BOX.min) / (DOODLE_BOX.max - DOODLE_BOX.min)));
  const marker = rnd() < 0.7;
  const size = (marker ? 14 : 16) + Math.round(grow * 5 + rnd());
  return { brush: marker ? 'marker' : 'crayon', size };
}

/** Brush, size and colour for a mess scribble: marker 26 to 32 or crayon 28 to 34, in a mess ink. */
export function messBrush(rnd) {
  const marker = rnd() < 0.5;
  return {
    brush: marker ? 'marker' : 'crayon',
    size: (marker ? 26 : 28) + Math.floor(rnd() * 7),
    color: MESS_INKS[Math.floor(rnd() * MESS_INKS.length)],
  };
}

/**
 * The image check's per-pixel skin-tone rule (isSkin in
 * src/workers/nsfwWatcher.worker.js), for one #rrggbb colour. Anything that
 * is not a colour answers true, so an unknown colour is never waved through.
 */
export function isSkinLikeHex(hex) {
  if (typeof hex !== 'string' || !HEX_COLOR.test(hex)) {
    return true;
  }
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const rgbRule = r > 95 && g > 40 && b > 20 && max - min > 15 && Math.abs(r - g) > 15 && r > g && r > b;
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  const ycbcrRule = cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173;
  return rgbRule || ycbcrRule;
}

/** Roughly how much page a stroke covers, in px squared: its length times its width. */
export function strokeArea(points, size) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return length * Math.max(0, Number(size) || 0);
}
