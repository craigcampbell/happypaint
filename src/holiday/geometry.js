// Pure geometry for the holiday decorations (docs/specs/holiday.md 3.2, 6.3):
// strings of Christmas lights, snowflakes, where flakes may go, and the maths
// that lays an overlay exactly over a transformed image. No DOM, no Node
// globals: the lazy holiday chunk and the Node tests both import it.

export const BULB_COLOURS = ['#e7472d', '#ff9f1c', '#22b07a', '#3d8bf2', '#ff5fa2'];
// The bot (src/data/bots.js order: Pip, Fern, Momo, Zed) who paints each colour.
export const BULB_OWNERS = [0, 0, 1, 2, 3];
export const INK = '#181916';
export const PAPER = '#fffdf6';

// Small seeded generator (mulberry32), the poster's own.
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (min, value, max) => Math.min(max, Math.max(min, value));

// The poster's lights for a stage `width` px wide whose page headline is set at
// `unit` px: { lift, swags, span, sag, L, wire } (3.2). `lift` is how far the
// tie points' layer reaches above the stage: never into the `room` there is
// above it (less 2 px), but always enough for the little loop at a tie point.
export function posterLightsSize(width, unit, room = Infinity) {
  const L = clamp(11, 0.03 * width, 22);
  const lift = Math.round(Math.max(0.4 * L, Math.min(clamp(8, 0.022 * width, 18), room - 2)));
  const swags = width < 620 ? 2 : 3;
  const span = (0.96 * width) / swags;
  return { lift, swags, span, sag: Math.min(0.08 * span, Math.max(10, 0.12 * unit)), L, wire: Math.max(2, 0.0045 * width) };
}

// A string of lights hung between tie points: { wires, bulbs } in the caller's
// coordinates. Each wire is one stroke per swag (a small loop at its start
// tie); each bulb is { colour, owner, at (body centre), size (glow diameter),
// socket, body, shine } with socket, body and shine as strokes
// ({ width, points }).
//   x0, x1   the first and last tie point; y the tie line
//   swags    how many swags between them; sag how far each hangs
//   L        bulb length; wire the wire's width; count bulbs per swag (default from L)
export function stringLights({ x0, x1, y, swags, sag, L, wire, count, rand }) {
  const wires = [];
  const bulbs = [];
  const span = (x1 - x0) / swags;
  const per = count || Math.max(3, Math.round(span / (2.6 * L)));
  const offset = Math.floor(rand() * BULB_COLOURS.length);
  const at = (s, t) => [x0 + span * (s + t), y + 4 * sag * t * (1 - t)];
  let n = 0;
  for (let s = 0; s < swags; s += 1) {
    const points = [];
    const loop = 0.18 * L;
    const [tx, ty] = at(s, 0);
    // A small loop round the tie point (a twist of wire on a hook), then the swag.
    for (let i = 0; i <= 8; i += 1) {
      const a = Math.PI / 2 + (i / 8) * 2 * Math.PI;
      points.push([tx + Math.cos(a) * loop, ty + Math.sin(a) * loop]);
    }
    for (let i = 1; i <= 24; i += 1) {
      const [px, py] = at(s, i / 24);
      points.push([px, py + (i < 24 ? (rand() - 0.5) * 1.2 : 0)]);
    }
    wires.push({ width: wire, points });
    for (let b = 0; b < per; b += 1) {
      const t = (b + 0.5) / per;
      const [px, py] = at(s, t);
      // Hang along the wire's normal, give or take 8 degrees.
      const slope = (4 * sag * (1 - 2 * t)) / span;
      const angle = Math.atan2(1, -slope) + ((rand() - 0.5) * 16 * Math.PI) / 180;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const px2 = -dy;
      const py2 = dx; // across the bulb
      const along = (d, side = 0) => [px + dx * d + px2 * side, py + dy * d + py2 * side];
      const colour = (offset + n) % BULB_COLOURS.length;
      n += 1;
      const centre = along(0.25 * L + 0.39 * L);
      // The body: two loops, the outer one a teardrop (narrower by the socket).
      const body = [];
      for (let i = 0; i <= 26; i += 1) {
        const f = i / 26;
        const a = f * 4 * Math.PI;
        const outer = f < 0.5;
        const rx = (outer ? 0.18 : 0.07) * L;
        const ry = (outer ? 0.26 : 0.11) * L;
        const c = Math.cos(a);
        const s2 = Math.sin(a);
        const taper = 1 - 0.22 * Math.max(0, -c);
        body.push(along(0.64 * L + c * ry, s2 * rx * taper));
      }
      bulbs.push({
        colour: BULB_COLOURS[colour], owner: BULB_OWNERS[colour], at: centre, size: 2.6 * L,
        socket: { width: 0.4 * L, points: [along(0.02 * L), along(0.27 * L)] },
        body: { width: 0.26 * L, points: body },
        shine: { width: 0.14 * L, points: [along(0.52 * L, -0.12 * L), along(0.64 * L, -0.15 * L)] },
      });
    }
  }
  return { wires, bulbs };
}

// A six-armed snowflake with a V near the end of every arm, as one stroke per
// arm (centre out to the tip, the V drawn on the way): { width, points }[].
export function flakeStrokes(cx, cy, size, turn, width) {
  const r = size / 2;
  const strokes = [];
  for (let k = 0; k < 6; k += 1) {
    const a = turn + (k * Math.PI) / 3;
    const p = d => [cx + Math.cos(a) * d * r, cy + Math.sin(a) * d * r];
    const branch = (d, side) => {
      const b = a + side * 0.75;
      return [cx + Math.cos(a) * d * r + Math.cos(b) * 0.3 * r, cy + Math.sin(a) * d * r + Math.sin(b) * 0.3 * r];
    };
    strokes.push({ width, points: [p(0.05), p(0.6), branch(0.6, 1), p(0.6), branch(0.6, -1), p(0.6), p(1)] });
  }
  return strokes;
}

// Up to `most` clear spots for flakes in a w x h box, never on a taken rect
// ({ x, y, w, h }, already grown by the caller's margin). Seeded tries on a
// 4 x 3 grid of cells. Returns [{ x, y, size }] (centre and size).
export function placeFlakes(taken, w, h, { most = 6, min = 16, max = 28, edge = 6, rand }) {
  const spots = [];
  const blocked = taken.slice();
  for (let tries = 0; tries < 160 && spots.length < most; tries += 1) {
    const cell = Math.floor(rand() * 12);
    const size = min + rand() * (max - min);
    const cw = w / 4;
    const ch = h / 3;
    const x = (cell % 4) * cw + rand() * cw;
    const y = Math.floor(cell / 4) * ch + rand() * ch;
    const box = { x: x - size / 2, y: y - size / 2, w: size, h: size };
    if (box.x < edge || box.y < edge || box.x + box.w > w - edge || box.y + box.h > h - edge) continue;
    if (blocked.some(r => box.x < r.x + r.w && box.x + box.w > r.x && box.y < r.y + r.h && box.y + box.h > r.y)) continue;
    spots.push({ x, y, size });
    blocked.push({ x: box.x - 8, y: box.y - 8, w: box.w + 16, h: box.h + 16 });
  }
  return spots;
}

// Where an overlay must go to lie exactly over an image's content box, given
// the image's offset box, its client box and its computed transform (a 2-D
// matrix [a, b, c, d, e, f] or null): { left, top, width, height, origin }
// with origin the image's border-box centre in the overlay's own box, so the
// same transform about that origin carries the overlay with the image.
export function mirrorBox({ offsetLeft, offsetTop, offsetWidth, offsetHeight, clientLeft, clientTop, clientWidth, clientHeight }) {
  return {
    left: offsetLeft + clientLeft, top: offsetTop + clientTop, width: clientWidth, height: clientHeight,
    origin: [offsetWidth / 2 - clientLeft, offsetHeight / 2 - clientTop],
  };
}

// A point of the overlay's own box ([x, y]) in the offset parent's coordinates.
export function mapThrough(box, matrix, [x, y]) {
  const [a, b, c, d, e, f] = matrix || [1, 0, 0, 1, 0, 0];
  const u = x - box.origin[0];
  const v = y - box.origin[1];
  return [box.left + box.origin[0] + a * u + c * v + e, box.top + box.origin[1] + b * u + d * v + f];
}

// The postcard's decorations in its own pixels (1080 x 720, the image's
// natural grid; docs/specs/holiday.md 6.3): lights across the airmail border,
// four flakes in the cream sky. `css` is the postcard's width on screen.
export const POSTCARD = { w: 1080, h: 720 };
export function postcardLights(css, rand) {
  const k = POSTCARD.w / css; // postcard px per CSS px
  const L = (css <= 400 ? 10 : 12) * k;
  return stringLights({ x0: 24, x1: POSTCARD.w - 24, y: 26, swags: 4, sag: 24, L, wire: Math.max(1.6, 1.6 * k), count: Math.max(2, Math.round(Math.min(14, Math.round(css / 34)) / 4)), rand });
}
export const POSTCARD_FLAKES = [[115, 80, 34], [705, 68, 28], [100, 335, 30], [770, 335, 26]];
