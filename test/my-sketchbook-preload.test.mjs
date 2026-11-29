/* eslint-env node */
// The sketchbook viewer's image planner (docs/specs/sketchbook.md 10.5, test plan 16.1).
//   node --test test/my-sketchbook-preload.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';

import { PRELOAD, initialWindow, lowMemoryDevice, planLoads, windowSettled } from '../src/utils/mySketchbookPreload.js';

const S = (...n) => new Set(n);

test('initial: current plus the next three, nothing else', () => {
  assert.deepEqual(planLoads({ current: 0, total: 100, phase: 'initial' }).load, [1, 2, 3], 'from the cover');
  assert.deepEqual(planLoads({ current: 12, total: 100, phase: 'initial' }).load, [12, 13, 14, 15], 'from p=12');
  assert.deepEqual(planLoads({ current: 12, total: 100, phase: 'initial', loaded: S(13), loading: S(14) }).load, [12, 15]);
  for (let current = 0; current <= 100; current += 1) {
    const { load } = planLoads({ current, total: 100, phase: 'initial' });
    assert.ok(load.length <= 4);
    assert.ok(load.every((n) => n >= Math.max(1, current) && n <= current + 3 && n <= 100));
  }
});

test('edge cases: tiny and empty books', () => {
  assert.deepEqual(planLoads({ current: 0, total: 2, phase: 'initial' }).load, [1, 2]);
  assert.deepEqual(planLoads({ current: 2, total: 2, phase: 'initial' }).load, [2]);
  assert.deepEqual(planLoads({ current: 0, total: 0, phase: 'initial' }).load, []);
  assert.deepEqual(planLoads({ current: 0, total: 0, phase: 'idle', settledAt: 0, now: 99999 }).load, []);
  assert.deepEqual(initialWindow(0, 0), []);
});

test('idle: nothing until the window settled and idleGapMs passed, then one at a time', () => {
  const base = { current: 0, total: 100, phase: 'idle' };
  assert.deepEqual(planLoads({ ...base, loaded: S(1, 2), settledAt: 0, now: 99999 }).load, [], 'window not settled');
  assert.equal(windowSettled({ current: 0, total: 100, loaded: S(1, 2), failed: S(3) }), true, 'failed pages count as settled');
  assert.deepEqual(planLoads({ ...base, loaded: S(1, 2, 3), settledAt: null, now: 5000 }).load, []);
  assert.deepEqual(planLoads({ ...base, loaded: S(1, 2, 3), settledAt: 1000, now: 1000 + PRELOAD.idleGapMs - 1 }).load, []);
  assert.deepEqual(planLoads({ ...base, loaded: S(1, 2, 3), settledAt: 1000, now: 1000 + PRELOAD.idleGapMs }).load, [4]);
  assert.deepEqual(planLoads({ ...base, loaded: S(1, 2, 3), failed: S(4), settledAt: 0, now: 99999 }).load, [5], 'a failed page is not retried');
});

test('idle respects maxConcurrent', () => {
  assert.deepEqual(planLoads({ current: 0, total: 100, phase: 'idle', loaded: S(1, 2, 3), loading: S(4, 5), settledAt: 0, now: 99999 }).load, []);
  assert.deepEqual(planLoads({ current: 0, total: 100, phase: 'idle', loaded: S(1, 2, 3), loading: S(4), settledAt: 0, now: 99999 }).load, [5]);
});

test('idle walks ahead to 10, then 2 behind, then stops', () => {
  const loaded = S(20, 21, 22, 23);
  const seen = [];
  for (;;) {
    const { load } = planLoads({ current: 20, total: 100, phase: 'idle', loaded, settledAt: 0, now: 99999 });
    if (!load.length) break;
    assert.equal(load.length, 1);
    seen.push(load[0]);
    loaded.add(load[0]);
  }
  assert.deepEqual(seen, [24, 25, 26, 27, 28, 29, 30, 19, 18]);
});

test('low memory: never more than 3 ahead, unload beyond [-2, +3]', () => {
  const loaded = S(10, 11, 12, 13);
  const seen = [];
  for (;;) {
    const { load } = planLoads({ current: 10, total: 100, phase: 'idle', loaded, settledAt: 0, now: 99999, lowMemory: true });
    if (!load.length) break;
    seen.push(load[0]);
    loaded.add(load[0]);
  }
  assert.deepEqual(seen, [9, 8]);
  assert.deepEqual(planLoads({ current: 20, total: 100, phase: 'initial', loaded: S(10, 17, 18, 19, 20, 23, 24), lowMemory: true }).unload, [10, 17, 24]);
  assert.equal(lowMemoryDevice({ deviceMemory: 1 }), true);
  assert.equal(lowMemoryDevice({ deviceMemory: 8, connection: { saveData: true } }), true);
  assert.equal(lowMemoryDevice({ deviceMemory: 8, connection: { effectiveType: 'slow-2g' } }), true);
  assert.equal(lowMemoryDevice({ deviceMemory: 8, connection: { effectiveType: '4g' } }), false);
});

test('normal: unload beyond [-6, +10]', () => {
  const { unload } = planLoads({ current: 30, total: 100, phase: 'initial', loaded: S(10, 23, 24, 30, 40, 41, 60) });
  assert.deepEqual(unload, [10, 23, 41, 60]);
});

test('300 page turns, back and forth, never keep more than 17 loaded', () => {
  const loaded = new Set();
  let current = 0;
  let max = 0;
  let seed = 7;
  const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let turn = 0; turn < 300; turn += 1) {
    current = Math.min(300, Math.max(0, current + (rand() < 0.75 ? 1 : -1) * (rand() < 0.1 ? 7 : 1)));
    let plan = planLoads({ current, total: 300, phase: 'initial', loaded });
    plan.unload.forEach((n) => loaded.delete(n));
    plan.load.forEach((n) => loaded.add(n));
    for (let i = 0; i < 20; i += 1) {
      plan = planLoads({ current, total: 300, phase: 'idle', loaded, settledAt: 0, now: 99999 });
      plan.unload.forEach((n) => loaded.delete(n));
      plan.load.forEach((n) => loaded.add(n));
    }
    max = Math.max(max, loaded.size);
  }
  assert.ok(max <= 17, `kept ${max}`);
});
