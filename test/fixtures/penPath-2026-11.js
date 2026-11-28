// FROZEN copy of src/utils/penPath.js lines 1-110 (the sampler) at commit 8ebb836,
// taken before the pen path editing change. test/pen-path-parity.test.mjs
// checks the live sampler still gives byte-identical output for the mirror-only
// nodes the bots, the buddy and old studios build. Never edit this file.

// Pen path tool: an Illustrator-style Bezier path for mouse and keyboard
// painters. The path is only a guide: when it is finished it is sampled into
// ordinary brush points and replayed through the normal stroke pipeline, so
// what lands on the canvas (and on the wire) is a plain brush stroke.
//
// A node is { x, y, ox, oy } in document space. (ox, oy) is the outgoing
// handle offset; the incoming handle mirrors it. A corner node has ox = oy = 0.

export const PEN_SAMPLE_SPACING = 3; // doc px between replayed brush points
const PEN_PRESSURE = 0.7; // steady hand: a little heavier than a quick mouse flick
const PEN_TAPER_MIN = 0.12;
const PEN_TAPER_PEAK = 0.85;

function cubicAt(a, b, t) {
  const p1x = a.x + a.ox;
  const p1y = a.y + a.oy;
  const p2x = b.x - b.ox;
  const p2y = b.y - b.oy;
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return {
    x: w0 * a.x + w1 * p1x + w2 * p2x + w3 * b.x,
    y: w0 * a.y + w1 * p1y + w2 * p2y + w3 * b.y,
  };
}

function segmentPairs(nodes, closed) {
  const pairs = [];
  for (let i = 0; i + 1 < nodes.length; i += 1) {
    pairs.push([nodes[i], nodes[i + 1]]);
  }
  if (closed && nodes.length > 2) {
    pairs.push([nodes[nodes.length - 1], nodes[0]]);
  }
  return pairs;
}

// Flatten one segment finely enough that the polyline is the curve.
function flatten(a, b) {
  const rough =
    Math.hypot(a.ox, a.oy) + Math.hypot(b.ox, b.oy) + Math.hypot(b.x - a.x, b.y - a.y);
  const steps = Math.max(1, Math.min(1500, Math.ceil(rough)));
  const out = [];
  for (let i = 1; i <= steps; i += 1) {
    out.push(cubicAt(a, b, i / steps));
  }
  return out;
}

function smoothstep(t) {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

// Simulated pen pressure along the path. With taper the line swells in and
// thins out like a brush pen; a closed outline keeps one even weight.
export function penPressureAt(distance, total, { taper = true, closed = false } = {}) {
  if (!taper || closed || total <= 0) {
    return PEN_PRESSURE;
  }
  const ramp = Math.max(1, Math.min(total * 0.3, 110));
  const edge = Math.min(distance, total - distance);
  return PEN_TAPER_MIN + (PEN_TAPER_PEAK - PEN_TAPER_MIN) * smoothstep(edge / ramp);
}

// Sample the path into brush points: evenly spaced along each segment, with
// every node kept exactly so corners stay sharp.
export function samplePenPath(nodes, { closed = false, taper = true, spacing = PEN_SAMPLE_SPACING } = {}) {
  if (!Array.isArray(nodes) || nodes.length < 2) {
    return [];
  }
  const placed = [{ x: nodes[0].x, y: nodes[0].y, d: 0 }];
  let total = 0;
  for (const [a, b] of segmentPairs(nodes, closed)) {
    let prev = a;
    let carry = 0;
    const flat = flatten(a, b);
    flat.forEach((point, index) => {
      const step = Math.hypot(point.x - prev.x, point.y - prev.y);
      total += step;
      carry += step;
      const isNode = index === flat.length - 1;
      if (carry >= spacing || isNode) {
        placed.push({ x: point.x, y: point.y, d: total });
        carry = 0;
      }
      prev = point;
    });
  }
  return placed.map((point) => ({
    x: Math.round(point.x * 4) / 4,
    y: Math.round(point.y * 4) / 4,
    pressure: Math.round(penPressureAt(point.d, total, { taper, closed }) * 100) / 100,
  }));
}

// Hold Shift: snap the direction from `origin` to the nearest 45 degrees.
export function constrainAngle(origin, point) {
  const dx = point.x - origin.x;
  const dy = point.y - origin.y;
  const length = Math.hypot(dx, dy);
  if (length === 0) {
    return { x: point.x, y: point.y };
  }
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { x: origin.x + Math.cos(angle) * length, y: origin.y + Math.sin(angle) * length };
}
