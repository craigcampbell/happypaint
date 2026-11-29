// The sketchbook viewer's image planner (docs/specs/sketchbook.md 10.5): greedy but polite.
// The owner asked: "Do not load all the images ... load 3 images in the background and
// slowly add more." Pure and unit-tested (test/my-sketchbook-preload.test.mjs).
//
// Page numbers are 1..total; 0 is the cover (no image).
//  - 'initial' (on load and on every page turn): the current page and the next three,
//    nearest first. Nothing else. From the cover that is pages 1 to 3.
//  - 'idle': only once every page of that window has settled (loaded or failed) AND
//    idleGapMs has passed since: ONE page, the nearest unloaded one ahead (up to
//    idleAheadMax), else the nearest behind (up to 2), else none; never while
//    maxConcurrent idle loads are in flight.
//  - unload: every loaded page outside [current - keepBehind, current + idleAheadMax].
// lowMemory (navigator.deviceMemory <= 2, Save-Data, or a 2g connection) shrinks the
// windows to 3 ahead and 2 behind.

export const PRELOAD = Object.freeze({
  initialAhead: 3, idleAheadMax: 10, idleAheadMaxLow: 3, keepBehind: 6, keepBehindLow: 2, maxConcurrent: 2, idleGapMs: 1200,
});

const has = (set, n) => Boolean(set && set.has(n));

// The pages of the initial window for `current`, nearest first.
export function initialWindow(current, total) {
  const out = [];
  if (!(total > 0)) return out;
  const first = Math.max(1, current);
  const last = Math.min(total, (current >= 1 ? current : 0) + PRELOAD.initialAhead);
  for (let n = first; n <= last; n += 1) out.push(n);
  return out;
}

// Whether every page of the initial window has loaded or failed.
export function windowSettled({ current, total, loaded, failed }) {
  return initialWindow(current, total).every((n) => has(loaded, n) || has(failed, n));
}

export function lowMemoryDevice(nav = typeof navigator === "undefined" ? null : navigator) {
  if (!nav) return false;
  const mem = Number(nav.deviceMemory);
  const conn = nav.connection || {};
  return (Number.isFinite(mem) && mem > 0 && mem <= 2) || conn.saveData === true || /(^|-)2g$/.test(String(conn.effectiveType || ""));
}

// { current, total, loaded: Set, loading: Set, failed?: Set, phase, lowMemory, settledAt?, now? }
// -> { load: number[], unload: number[] }
export function planLoads({ current = 0, total = 0, loaded = new Set(), loading = new Set(), failed = new Set(), phase = "initial", lowMemory = false, settledAt = null, now = Date.now() } = {}) {
  const ahead = lowMemory ? PRELOAD.idleAheadMaxLow : PRELOAD.idleAheadMax;
  const behind = lowMemory ? PRELOAD.keepBehindLow : PRELOAD.keepBehind;
  const lo = Math.max(1, current - behind);
  const hi = Math.min(total, Math.max(current, 0) + ahead);
  const unload = [...loaded].filter((n) => n < lo || n > hi).sort((a, b) => a - b);
  const busy = (n) => has(loaded, n) || has(loading, n) || has(failed, n);
  if (phase === "initial") {
    return { load: initialWindow(current, total).filter((n) => !busy(n)), unload };
  }
  // idle
  if (!windowSettled({ current, total, loaded, failed })) return { load: [], unload };
  if (settledAt == null || now - settledAt < PRELOAD.idleGapMs) return { load: [], unload };
  if ((loading?.size || 0) >= PRELOAD.maxConcurrent) return { load: [], unload };
  for (let n = Math.max(1, current + 1); n <= hi; n += 1) if (!busy(n)) return { load: [n], unload };
  for (let n = current - 1; n >= Math.max(1, current - 2); n -= 1) if (!busy(n)) return { load: [n], unload };
  return { load: [], unload };
}
