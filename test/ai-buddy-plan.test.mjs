// The paint buddy's request normaliser (src/data/aiBuddy.js) and drawing plan
// (server/aiBuddyPlan.js): the schema, the validator, the plan-to-strokes
// geometry, the length and warm budgets, and a seeded fuzz run.
//
//   node --test test/ai-buddy-plan.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  AI_BUDDY_CONSENT_VERSION, BUDDY_IDEAS, BUDDY_LABEL, BUDDY_NAME, MAX_BUDDY_PROMPT, getBuddyRequest,
} from '../src/data/aiBuddy.js';
import {
  LIMITS, PALETTE, PLAN_RULES, PLAN_SCHEMA, estimateOps, planToStrokes, validatePlan, widthsFor,
} from '../server/aiBuddyPlan.js';
import { HEADROOM_OPS } from '../server/aiBuddy.js';
import { isSkinLikeHex } from '../server/botDoodles.js';
import { BORDER_PLAN, SAMPLE_PLAN, hostilePlan } from './fixtures/buddy-plans.mjs';

const area = (side, x = 1560, y = 760) => ({ x, y, w: side, h: side });
// The engine's op count for a painting job (server/roomBots.js checkPainting, points strokes,
// default speed 1.3, BATCH_MS 240). P12's HEADROOM_OPS must cover it for every plan.
const engineOps = (strokes) => strokes.reduce((sum, stroke) => sum
  + Math.min(stroke.points.length, Math.ceil(stroke.length / (1.3 * 240 * 0.5))) + 2, 0);
const yes = () => true;
const no = () => false;

// The drawing square: the square of side min(w, h) centred in the area, inset by 6% of the side.
function drawingSquare(a) {
  const side = Math.min(a.w, a.h);
  const x0 = a.x + (a.w - side) / 2;
  const y0 = a.y + (a.h - side) / 2;
  return { left: x0 + 0.06 * side, top: y0 + 0.06 * side, right: x0 + 0.94 * side, bottom: y0 + 0.94 * side, side };
}

function insideSquare(point, sq) {
  return point.x >= sq.left && point.x <= sq.right && point.y >= sq.top && point.y <= sq.bottom;
}

function polylineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return length;
}

// The warm rule replayed on the output: a stroke counts while the running
// total stays within the budget; from the first stroke past it, every warm
// stroke must be black.
function checkWarm(strokes, isWarm) {
  let total = 0;
  let full = false;
  for (const stroke of strokes) {
    if (!isWarm(stroke.color)) continue;
    const add = stroke.length * stroke.size;
    if (!full && total + add <= LIMITS.warmPx2) total += add;
    else {
      full = true;
      assert.equal(stroke.color, PALETTE.black);
    }
  }
  return total;
}

function collectObjects(value, seen = new Set()) {
  if (value && typeof value === 'object' && !seen.has(value)) {
    seen.add(value);
    for (const child of Object.values(value)) collectObjects(child, seen);
  }
  return seen;
}

test('constants', () => {
  assert.match(AI_BUDDY_CONSENT_VERSION, /^[a-z0-9-]+$/);
  assert.equal(MAX_BUDDY_PROMPT, 120);
  assert.equal(BUDDY_NAME, 'Buddy');
  assert.equal(BUDDY_LABEL, 'Buddy the bot');
  assert.equal(BUDDY_IDEAS.length, 6);
  for (const idea of BUDDY_IDEAS) assert.deepEqual(getBuddyRequest({ prompt: idea }), { prompt: idea });
  assert.equal(Object.keys(PALETTE).length, 11);
  for (const hex of Object.values(PALETTE)) assert.match(hex, /^#[0-9a-f]{6}$/);
  assert.equal(typeof PLAN_RULES, 'string');
  assert.ok(PLAN_RULES.startsWith('You are Buddy, a friendly drawing robot'));
  assert.ok(PLAN_RULES.includes('set "draw" to false and return an empty "strokes" list.'));
});

test('getBuddyRequest normalises the idea', () => {
  assert.deepEqual(getBuddyRequest({ prompt: '   a  cat \t in\na   hat  ' }), { prompt: 'a cat in a hat' });
  assert.deepEqual(getBuddyRequest({ prompt: 'a\tcat' }), { prompt: 'a cat' });
  assert.deepEqual(getBuddyRequest({ prompt: 'a\r\n\u0007cat' }), { prompt: 'a cat' });
  assert.equal(getBuddyRequest({ prompt: 'x'.repeat(120) }).prompt.length, 120);
  assert.equal(getBuddyRequest({ prompt: 'x'.repeat(121) }), null);
  assert.equal(getBuddyRequest({ prompt: ' '.repeat(300) + 'cat' + ' '.repeat(97) }).prompt, 'cat');
  assert.equal(getBuddyRequest({ prompt: ' '.repeat(401) }), null);
  assert.equal(getBuddyRequest({ prompt: 'cat' + ' '.repeat(398) }), null); // 401 raw characters, rejected unread
  // Format characters are removed, not replaced by a space.
  assert.deepEqual(getBuddyRequest({ prompt: 'da​mn' }), { prompt: 'damn' });
  assert.deepEqual(getBuddyRequest({ prompt: 'sh‮it' }), { prompt: 'shit' });
  assert.deepEqual(getBuddyRequest({ prompt: 'f­uck' }), { prompt: 'fuck' });
  assert.deepEqual(getBuddyRequest({ prompt: '﻿a cat⁠' }), { prompt: 'a cat' });
  assert.equal(getBuddyRequest({ prompt: '​‮­' }), null);
  assert.equal(getBuddyRequest({ prompt: '' }), null);
  assert.equal(getBuddyRequest({ prompt: '  \n ' }), null);
  assert.equal(getBuddyRequest({ prompt: 42 }), null);
  assert.equal(getBuddyRequest({}), null);
  assert.equal(getBuddyRequest(null), null);
  assert.equal(getBuddyRequest(undefined), null);
  assert.deepEqual(getBuddyRequest({ prompt: 'ａ cat' }), { prompt: 'a cat' }); // NFKC
});

test('PLAN_SCHEMA uses only portable keywords and is closed everywhere', () => {
  const allowed = new Set(['type', 'properties', 'required', 'additionalProperties', 'items', 'enum']);
  let objects = 0;
  const walk = (node) => {
    for (const key of Object.keys(node)) assert.ok(allowed.has(key), 'keyword ' + key);
    if (node.type === 'object') {
      objects += 1;
      assert.equal(node.additionalProperties, false);
      assert.deepEqual([...node.required].sort(), Object.keys(node.properties).sort());
      for (const child of Object.values(node.properties)) walk(child);
    }
    if (node.items) walk(node.items);
  };
  walk(PLAN_SCHEMA);
  assert.equal(objects, 2);
  assert.deepEqual(PLAN_SCHEMA.properties.strokes.items.properties.color.enum, Object.keys(PALETTE));
  assert.deepEqual(PLAN_SCHEMA.properties.brush.enum, ['marker', 'crayon']);
});

test('validatePlan accepts the sample plan and rebuilds it', () => {
  const result = validatePlan(SAMPLE_PLAN);
  assert.equal(result.ok, true);
  assert.equal(result.plan.brush, 'marker');
  assert.equal(result.plan.strokes.length, 21);
  assert.deepEqual(result.plan.strokes, SAMPLE_PLAN.strokes);
  const input = collectObjects(SAMPLE_PLAN);
  for (const object of collectObjects(result)) assert.equal(input.has(object), false);
});

test('validatePlan refusals and unusable plans', () => {
  assert.deepEqual(validatePlan({ draw: false, brush: 'marker', strokes: SAMPLE_PLAN.strokes }), { ok: false, code: 'refused' });
  assert.deepEqual(validatePlan({ draw: false, brush: 'marker', strokes: [] }), { ok: false, code: 'refused' });
  for (const raw of ['{"draw":true}', [SAMPLE_PLAN], null, 7, { draw: 'true', strokes: [] }, { brush: 'marker', strokes: [] }]) {
    assert.deepEqual(validatePlan(raw), { ok: false, code: 'bad_plan' });
  }
  assert.deepEqual(validatePlan({ draw: true, brush: 'marker' }), { ok: false, code: 'bad_plan' });
  assert.deepEqual(validatePlan({ draw: true, brush: 'marker', strokes: 'lots' }), { ok: false, code: 'bad_plan' });
  assert.deepEqual(validatePlan({ draw: true, brush: 'marker', strokes: [] }), { ok: false, code: 'bad_plan' });
  assert.deepEqual(validatePlan({ draw: true, brush: 'marker', strokes: [
    { shape: 'line', color: 'black', width: 'thin', pts: [10, 10, 10.3, 10.2, 10, 10.4] },
    { shape: 'polygon', color: 'black', width: 'thin', pts: [10, 10, 20, 20] },
    { shape: 'line', color: 'black', width: 'thin', pts: [10, 10] },
  ] }), { ok: false, code: 'bad_plan' });
  assert.deepEqual(validatePlan(Object.assign(Object.create({ evil: 1 }), { draw: true, strokes: SAMPLE_PLAN.strokes })), { ok: false, code: 'bad_plan' });
});

test('validatePlan cleans every field', () => {
  const line = (extra) => ({ shape: 'line', color: 'black', width: 'thin', pts: [10, 10, 90, 90], ...extra });
  const { plan } = validatePlan({ draw: true, brush: 'eraser', text: 'hi', note: 'n', strokes: [
    line({ shape: 'spiral' }),
    line({ color: '#ff0000' }),
    line({ width: 'huge' }),
    line({ text: 'BUTT', note: 'x', name: 'Bob' }),
    { shape: 'oval', color: 'blue', width: 'thick', pts: [50, 50, 10] },
    { shape: 'oval', color: 'blue', width: 'thick', pts: [50, 50, 10, 10, 10] },
    { shape: 'oval', color: 'blue', width: 'thick', pts: [5, 98, -30, 0.2] },
    { shape: 'oval', color: 'blue', width: 'thick', pts: [50, 50, 400, 70] },
    line({ pts: [-50, 250.04, 33.333, 66.666, 10] }),
    line({ pts: [10, 10, 'x', 20] }),
    line({ pts: [10, 10, NaN, 20] }),
    line({ pts: [10, 10, Infinity, 20] }),
    line({ pts: [10, 10, null, 20] }),
    line({ pts: Array.from({ length: 120 }, (_, i) => (i * 7) % 100) }),
  ] });
  assert.equal(plan.brush, 'marker');
  assert.deepEqual(Object.keys(plan), ['brush', 'strokes']);
  const s = plan.strokes;
  assert.equal(s.length, 7);
  assert.equal(s[0].color, 'black');
  assert.equal(s[1].width, 'medium');
  assert.deepEqual(Object.keys(s[2]), ['shape', 'color', 'width', 'pts']);
  assert.deepEqual(s[3].pts, [30, 98, 30, 1]); // radii 30 and 1, centre pulled inside
  assert.deepEqual(s[4].pts, [50, 50, 50, 50]);
  assert.deepEqual(s[5].pts, [0, 100, 33.3, 66.7]); // clamped, rounded, odd trailing number cut
  assert.equal(s[6].pts.length, 48); // 60 points cut to 24
  assert.equal(JSON.stringify(plan).includes('BUTT'), false);
  assert.equal(JSON.stringify(plan).includes('note'), false);
  assert.equal(JSON.stringify(plan).includes('text'), false);
  assert.equal(validatePlan({ draw: true, brush: 'crayon', strokes: [line()] }).plan.brush, 'crayon');
});

test('validatePlan caps strokes and points', () => {
  const many = { draw: true, brush: 'marker', strokes: Array.from({ length: 200 }, (_, i) => ({
    shape: 'line', color: 'black', width: 'thin', pts: [i % 90, 5, (i % 90) + 5, 50],
  })) };
  assert.equal(validatePlan(many).plan.strokes.length, 40);
  const hostile = validatePlan(hostilePlan());
  assert.equal(hostile.ok, true);
  assert.equal(hostile.plan.strokes.length, 16); // the 400-point total
  let total = 0;
  for (const stroke of hostile.plan.strokes) total += stroke.shape === 'oval' ? 4 : stroke.pts.length / 2;
  assert.ok(total <= 400);
  assert.deepEqual([...new Set(hostile.plan.strokes.map((st) => st.color))].sort(), ['black', 'red']);
  assert.equal(hostile.plan.brush, 'marker');
});

for (const side of [480, 900]) {
  test('planToStrokes at ' + side + ' px: inside the drawing square, allow-listed settings', () => {
    const a = area(side);
    const sq = drawingSquare(a);
    const { plan } = validatePlan(SAMPLE_PLAN);
    const strokes = planToStrokes(plan, a, { isWarm: no });
    assert.equal(strokes.length, 21);
    const widths = widthsFor(side);
    plan.strokes.forEach((src, i) => {
      const out = strokes[i];
      assert.equal(out.brush, 'marker');
      assert.equal(out.size, widths[src.width]);
      assert.equal(out.color, PALETTE[src.color]);
      assert.ok(out.points.length >= 2);
      for (const p of out.points) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.pressure));
        assert.ok(insideSquare(p, sq), JSON.stringify(p));
      }
      const closed = src.shape === 'oval' || src.shape === 'polygon' || src.shape === 'blob';
      if (closed) for (const p of out.points) assert.equal(p.pressure, 0.7);
      else assert.equal(out.points[0].pressure, 0.12);
      assert.ok(Math.abs(out.length - polylineLength(out.points)) < 1e-6);
      assert.ok(out.length <= 8 * side);
    });
    const total = strokes.reduce((sum, st) => sum + st.length, 0);
    assert.ok(total <= 26 * side);
    assert.equal(estimateOps(strokes), Math.ceil(total / 300) + 2 * strokes.length);
  });
}

test('widthsFor and the brush-inside-the-area bound', () => {
  assert.deepEqual(widthsFor(900), { thin: 10, medium: 16, thick: 25 });
  assert.deepEqual(widthsFor(480), { thin: 6, medium: 9, thick: 13 });
  for (let side = 480; side <= 900; side += 1) {
    assert.ok(0.06 * side >= 1.05 * widthsFor(side).thick + 12, 'side ' + side);
  }
});

test('the brush stays inside the area for the border plan', () => {
  for (const side of [480, 600, 777, 900]) {
    const a = area(side, 100, 200);
    const { plan } = validatePlan(BORDER_PLAN);
    const strokes = planToStrokes(plan, a, { isWarm: no });
    assert.equal(strokes.length, 3);
    for (const stroke of strokes) {
      assert.equal(stroke.brush, 'crayon');
      for (const p of stroke.points) {
        const nearest = Math.min(p.x - a.x, a.x + a.w - p.x, p.y - a.y, a.y + a.h - p.y);
        assert.ok(nearest >= 0.06 * side, side + ': ' + nearest);
      }
    }
  }
});

test('a non-square area centres the drawing square', () => {
  const a = { x: 0, y: 0, w: 900, h: 600 };
  const sq = drawingSquare(a);
  assert.equal(sq.left, 150 + 36);
  const strokes = planToStrokes(validatePlan(BORDER_PLAN).plan, a, { isWarm: no });
  for (const stroke of strokes) {
    assert.equal(stroke.size, widthsFor(600).thick);
    for (const p of stroke.points) assert.ok(insideSquare(p, sq));
  }
  assert.deepEqual(planToStrokes(validatePlan(BORDER_PLAN).plan, { x: 0, y: 0, w: NaN, h: 10 }), []);
  assert.deepEqual(planToStrokes(null, a), []);
});

test('an oval with equal radii is round and a curve through collinear points stays on the line', () => {
  const a = area(900);
  const sq = drawingSquare(a);
  const scale = 0.88 * 900 / 100;
  const [oval] = planToStrokes(validatePlan({ draw: true, brush: 'marker', strokes: [
    { shape: 'oval', color: 'black', width: 'thick', pts: [50, 50, 40, 40] },
  ] }).plan, a, { isWarm: no });
  const cx = sq.left + 50 * scale;
  const cy = sq.top + 50 * scale;
  const r = 40 * scale;
  for (let k = 0; k < 16; k += 1) {
    const angle = (k / 16) * 2 * Math.PI;
    let best = null;
    let bestGap = Infinity;
    for (const p of oval.points) {
      const gap = Math.abs(Math.atan2(Math.sin(Math.atan2(p.y - cy, p.x - cx) - angle), Math.cos(Math.atan2(p.y - cy, p.x - cx) - angle)));
      if (gap < bestGap) { bestGap = gap; best = p; }
    }
    assert.ok(bestGap < 0.05);
    assert.ok(Math.abs(Math.hypot(best.x - cx, best.y - cy) - r) <= 1, 'angle ' + k);
  }
  for (const p of oval.points) assert.ok(Math.abs(Math.hypot(p.x - cx, p.y - cy) - r) <= 1);

  const [curve] = planToStrokes(validatePlan({ draw: true, brush: 'marker', strokes: [
    { shape: 'curve', color: 'black', width: 'thick', pts: [10, 10, 40, 40, 90, 90] },
  ] }).plan, a, { isWarm: no });
  for (const p of curve.points) assert.ok(Math.abs((p.x - sq.left) - (p.y - sq.top)) <= 0.5, JSON.stringify(p));
});

test('the length budget bounds the hostile plan', () => {
  for (const side of [480, 900]) {
    const a = area(side);
    const sq = drawingSquare(a);
    const strokes = planToStrokes(validatePlan(hostilePlan()).plan, a, { isWarm: no });
    assert.ok(strokes.length >= 3 && strokes.length <= 5, String(strokes.length));
    let total = 0;
    for (const stroke of strokes) {
      assert.ok(stroke.length <= 8 * side);
      assert.ok(stroke.points.length <= 2000);
      for (const p of stroke.points) assert.ok(insideSquare(p, sq));
      total += stroke.length;
    }
    assert.ok(total <= 26 * side);
    assert.ok(engineOps(strokes) <= HEADROOM_OPS, `engine ops ${engineOps(strokes)}`);
    assert.deepEqual([...new Set(strokes.map((s) => s.color))].sort(), [PALETTE.black, PALETTE.red].sort());
  }
});

test('the warm budget recolours to black and never changes colours that are not warm', () => {
  // The hostile plan with every stroke in red, so a recoloured stroke is any black one.
  const raw = hostilePlan();
  for (const stroke of raw.strokes) if (stroke && typeof stroke === 'object') stroke.color = 'red';
  const plan = validatePlan(raw).plan;
  const warm = planToStrokes(plan, area(900), { isWarm: yes });
  const total = checkWarm(warm, yes);
  assert.ok(total <= LIMITS.warmPx2);
  let kept = 0;
  let recoloured = false;
  for (const stroke of warm) {
    if (stroke.color === PALETTE.black) recoloured = true;
    else {
      assert.equal(stroke.color, PALETTE.red);
      assert.equal(recoloured, false, 'every stroke after the first recoloured one is black');
      kept += stroke.length * stroke.size;
    }
  }
  assert.ok(recoloured, 'the hostile plan reaches the warm budget');
  assert.ok(kept > 0 && kept <= LIMITS.warmPx2);
  const cold = planToStrokes(plan, area(900), { isWarm: no });
  assert.equal(cold.length, warm.length);
  for (const stroke of cold) assert.equal(stroke.color, PALETTE.red);
  // With the engine's own skin-tone rule, the sample plan keeps every colour.
  const sample = planToStrokes(validatePlan(SAMPLE_PLAN).plan, area(900), { isWarm: isSkinLikeHex });
  assert.equal(sample.length, 21);
  sample.forEach((stroke, i) => assert.equal(stroke.color, PALETTE[SAMPLE_PLAN.strokes[i].color]));
});

test('work bound: the hostile plan is validated and sampled in under 50 ms', () => {
  planToStrokes(validatePlan(hostilePlan()).plan, area(900), { isWarm: yes }); // warm the JIT once
  const raw = hostilePlan();
  const started = performance.now();
  const strokes = planToStrokes(validatePlan(raw).plan, area(900), { isWarm: yes });
  const took = performance.now() - started;
  assert.ok(strokes.length > 0);
  assert.ok(took < 50, took + ' ms');
});

// ---- Fuzz ------------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAIL_STROKE = { shape: 'line', color: 'red', width: 'thin', pts: [1, 2, 99, 98] };

function fuzzPlan(rnd) {
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const number = () => pick([
    () => Math.round(rnd() * 100), () => rnd() * 300 - 100, () => -rnd() * 1e6, () => rnd() * 1e308,
    () => -1e308, () => NaN, () => Infinity, () => -Infinity, () => 0, () => 100, () => 50.05,
  ])();
  const junk = (depth = 0) => pick([
    () => number(), () => pick(['', 'line', 'oval', 'red', 'thick', 'crayon', 'x'.repeat(500), '#000000;drop']),
    () => rnd() < 0.5, () => null, () => undefined,
    () => (depth > 2 ? [] : Array.from({ length: Math.floor(rnd() * 5) }, () => junk(depth + 1))),
    () => (depth > 2 ? {} : { a: junk(depth + 1), pts: junk(depth + 1), shape: junk(depth + 1) }),
  ])();
  const pts = () => {
    const roll = rnd();
    if (roll < 0.03) return Array.from({ length: 10000 }, () => rnd() * 140 - 20);
    if (roll < 0.08) return junk();
    const n = Math.floor(rnd() * 70);
    const out = [];
    for (let i = 0; i < n; i += 1) out.push(rnd() < 0.97 ? Math.round(rnd() * 120 - 10) : number());
    if (rnd() < 0.05) out.push(pick(['1', null, {}, [], NaN]));
    return out;
  };
  const stroke = () => {
    if (rnd() < 0.08) return junk();
    const s = {
      shape: rnd() < 0.9 ? pick(['line', 'curve', 'polygon', 'blob', 'oval']) : junk(),
      color: rnd() < 0.85 ? pick(Object.keys(PALETTE)) : junk(),
      width: rnd() < 0.85 ? pick(['thin', 'medium', 'thick']) : junk(),
      pts: pts(),
    };
    if (s.shape === 'oval' && rnd() < 0.7) s.pts = [number(), number(), number(), number()];
    if (rnd() < 0.1) s.text = 'hello';
    if (rnd() < 0.05) s.nested = { deep: { deeper: [1, 2, 3] } };
    return s;
  };
  if (rnd() < 0.05) return junk();
  const count = rnd() < 0.03 ? 10000 : Math.floor(rnd() * 80);
  return {
    draw: rnd() < 0.9 ? true : junk(),
    brush: pick(['marker', 'crayon', 'eraser', 7, null, 'airbrush']),
    // A 10,000-entry list repeats one cheap stroke after its first 60 (only the first 40 are read).
    strokes: rnd() < 0.04 ? junk() : Array.from({ length: count }, (_, k) => (k < 60 ? stroke() : TAIL_STROKE)),
    ...(rnd() < 0.2 ? { note: 'n'.repeat(1000), text: 'BUTT' } : {}),
  };
}

test('P12 headroom covers the engine\'s op count for the longest plans', () => {
  assert.equal(HEADROOM_OPS, 270);
  let worst = 0;
  // Forty strokes that use the whole length budget in many short or few long pieces.
  for (const perStroke of [2, 3, 4, 6, 10, 12, 24]) {
    for (const shape of ['line', 'polygon', 'curve', 'blob']) {
      const strokes = [];
      for (let i = 0; i < 40; i += 1) {
        const pts = [];
        for (let j = 0; j < perStroke; j += 1) pts.push(j % 2 ? 100 : 0, (i * 7 + j * 13) % 101);
        strokes.push({ shape, color: 'black', width: 'thin', pts });
      }
      const result = validatePlan({ draw: true, brush: 'marker', strokes });
      if (!result.ok) continue;
      for (const side of [480, 700, 900]) {
        const drawn = planToStrokes(result.plan, area(side), { isWarm: no });
        const ops = engineOps(drawn);
        worst = Math.max(worst, ops);
        assert.ok(ops <= HEADROOM_OPS, `${shape} x${perStroke} at ${side}: ${ops} engine ops`);
      }
    }
  }
  assert.ok(worst > 200, `the old 200-op headroom was too small for these plans (worst ${worst})`);
});

test('fuzz: 2,000 seeded plans never break the output bounds', () => {
  const rnd = mulberry32(20261123);
  const colours = new Set(Object.values(PALETTE));
  let accepted = 0;
  for (let i = 0; i < 2000; i += 1) {
    const raw = fuzzPlan(rnd);
    let result;
    assert.doesNotThrow(() => { result = validatePlan(raw); });
    if (!result.ok) {
      assert.ok(result.code === 'refused' || result.code === 'bad_plan');
      continue;
    }
    accepted += 1;
    const side = 480 + Math.floor(rnd() * 421);
    const a = { x: Math.floor(rnd() * 3000), y: Math.floor(rnd() * 1500), w: side + (rnd() < 0.3 ? Math.floor(rnd() * 200) : 0), h: side };
    const sq = drawingSquare(a);
    const strokes = planToStrokes(result.plan, a, { isWarm: yes });
    assert.ok(strokes.length <= 40);
    let points = 0;
    let length = 0;
    for (const stroke of strokes) {
      assert.ok(stroke.points.length >= 2 && stroke.points.length <= 2000);
      assert.ok(stroke.brush === 'marker' || stroke.brush === 'crayon');
      assert.ok(Number.isInteger(stroke.size) && stroke.size >= 6 && stroke.size <= 30);
      assert.ok(colours.has(stroke.color));
      assert.ok(stroke.length <= 8 * sq.side + 1e-6);
      for (const p of stroke.points) {
        assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
        assert.ok(p.pressure >= 0.05 && p.pressure <= 1);
        assert.ok(insideSquare(p, sq));
      }
      points += stroke.points.length;
      length += stroke.length;
    }
    assert.ok(points <= 12000);
    assert.ok(length <= 26 * sq.side + 1e-6);
    assert.ok(engineOps(strokes) <= HEADROOM_OPS, `engine ops ${engineOps(strokes)}`);
    assert.ok(checkWarm(strokes, yes) <= LIMITS.warmPx2);
    let engineWarm = 0;
    for (const stroke of strokes) if (isSkinLikeHex(stroke.color)) engineWarm += polylineLength(stroke.points) * stroke.size;
    assert.ok(engineWarm <= 300000);
  }
  assert.ok(accepted > 500, 'accepted ' + accepted);
});
