/* eslint-env node */
// Fill fix round 4, N1: the history cap's trim looked at every fill on a
// trimmed stroke's layer, for every stroke it trimmed, so a room holding
// thousands of tiny fills (each costs next to nothing of the page budget)
// made every op slow once the room was at its cap. Now:
//   - the fill ledger (server/fillLedger.js) keeps each layer's fills in a
//     grid and answers "which fills lie inside this box" from the cells the
//     box covers (fillsInside), and stays in step when the trim drops fills
//     from the middle of the history (remove), without a rebuild;
//   - fillDependentsAfter (server/fillDeps.js) asks the grid instead of
//     walking every later fill, and must give exactly fillDependents' answer;
//   - a frame holds at most FILL_OPS_PER_FRAME fill ops (src/utils/fill.js),
//     recolours and hidden fills included.
//
//   node --test test/fill-trim-index.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { FILL_OPS_PER_FRAME, FILL_PAGES_PER_FRAME, fillBudgetVerdict, fillFrameCost, fillReplayPlan, normalizeFillOp } from "../src/utils/fill.js";
import { fillDependents, fillDependentsAfter } from "../server/fillDeps.js";
import { createFillLedger } from "../server/fillLedger.js";

const W = 4000;
const H = 2500;
const layerKeyOf = (op) => `${op.frameId || "f0"}|${op.layerId}`;
const frameIdOf = (op) => op.frameId || "f0";
const lcg = (seed) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const holds = (box, op) => box.x0 <= op.box[0] && box.y0 <= op.box[1] && op.box[0] + op.box[2] <= box.x1 && op.box[1] + op.box[3] <= box.y1;
const isFill = (op) => op.kind === "fill" && normalizeFillOp(op);

function randomFill(rand, opId, near = null) {
  let x0;
  let y0;
  let w;
  let h;
  if (near && rand() < 0.6) {
    // Somewhere around a recent outline: inside it, across its edge or beside it.
    w = 1 + Math.floor(rand() * 120);
    h = 1 + Math.floor(rand() * 120);
    x0 = Math.max(0, Math.min(W - w, Math.floor(near.x - 80 + rand() * 160)));
    y0 = Math.max(0, Math.min(H - h, Math.floor(near.y - 80 + rand() * 160)));
  } else {
    const big = rand() < 0.1;
    w = big ? 1 + Math.floor(rand() * W) : 1 + Math.floor(rand() * 60);
    h = big ? 1 + Math.floor(rand() * H) : 1 + Math.floor(rand() * 60);
    x0 = Math.floor(rand() * (W - w + 1));
    y0 = Math.floor(rand() * (H - h + 1));
  }
  const x = x0 + Math.floor(rand() * w);
  const y = y0 + Math.floor(rand() * h);
  return { kind: "fill", v: 1, x, y, color: rand() < 0.5 ? "#e53935" : "#43a047", opacity: 1, tolerance: 0.16, box: [x0, y0, w, h], n: 1 + Math.floor(rand() * w * h), layerId: rand() < 0.8 ? "L0" : "L1", userId: "u", opId };
}

// A room's history: strokes of one to four ops (settings on the first op
// only, as clients send them), shapes (some mirrored), fills near them and
// anywhere, a few recolour claims.
function randomHistory(rand, count) {
  const ops = [];
  let opId = 0;
  let near = null;
  const open = [];
  while (ops.length < count) {
    const roll = rand();
    if (roll < 0.4) {
      // Start a stroke or continue one.
      if (open.length && rand() < 0.6) {
        const stroke = open[Math.floor(rand() * open.length)];
        const end = rand() < 0.4;
        const p = { x: Math.max(0, Math.min(W, stroke.at.x + (rand() - 0.5) * 300)), y: Math.max(0, Math.min(H, stroke.at.y + (rand() - 0.5) * 300)) };
        stroke.at = p;
        ops.push({ kind: "draw", strokeId: stroke.id, userId: stroke.userId, layerId: stroke.layerId, points: [p], ...(end ? { end: true } : {}), opId: (opId += 1) });
        if (end) open.splice(open.indexOf(stroke), 1);
        near = p;
      } else {
        const p = { x: rand() * W, y: rand() * H };
        const q = { x: Math.max(0, Math.min(W, p.x + (rand() - 0.5) * 400)), y: Math.max(0, Math.min(H, p.y + (rand() - 0.5) * 400)) };
        const stroke = { id: `s${opId + 1}`, userId: rand() < 0.5 ? "u" : "v", layerId: rand() < 0.8 ? "L0" : "L1", at: q };
        const end = rand() < 0.4;
        ops.push({ kind: "draw", strokeId: stroke.id, userId: stroke.userId, layerId: stroke.layerId, points: [p, q], settings: { brush: "marker", size: 2 + Math.floor(rand() * 30), color: "#111111", opacity: 1, ...(rand() < 0.15 ? { symmetry: "mirror" } : {}) }, ...(end ? { end: true } : {}), opId: (opId += 1) });
        if (!end) open.push(stroke);
        near = q;
      }
    } else if (roll < 0.52) {
      const x = rand() * (W - 600);
      const y = rand() * (H - 600);
      const size = 20 + rand() * 500;
      ops.push({ kind: "shape", tool: rand() < 0.5 ? "rect" : "ellipse", start: { x, y }, end: { x: x + size, y: y + size * (0.5 + rand()) }, opts: { size: 2 + Math.floor(rand() * 12), ...(rand() < 0.2 ? { symmetry: { mode: "mirror", copies: 2 } } : {}) }, layerId: rand() < 0.8 ? "L0" : "L1", userId: "u", opId: (opId += 1) });
      near = { x: x + size / 2, y: y + size / 2 };
    } else if (roll < 0.58 && ops.length && ops.at(-1).kind === "fill") {
      ops.push({ ...ops.at(-1), color: "#1e88e5", chain: 1, opId: (opId += 1) });
    } else {
      ops.push(randomFill(rand, (opId += 1), near));
    }
  }
  return ops;
}

// The server's trim, op lists only: the ops cut off the front, the ops that
// go (not fills; sometimes not every one, as when a stroke was seen before),
// and the rest of their open strokes with the fills on those layers among
// them (dropFillsLeaningOn's `near`).
function trimLists(rand, history, cut) {
  const removed = history.slice(0, cut);
  const rest = history.slice(cut);
  const gone = removed.filter((op) => op.kind !== "fill" && rand() < 0.85);
  const goneSet = new Set(gone);
  const layers = new Set(gone.map(layerKeyOf));
  const strokeOf = (op) => `${op.userId}:${op.strokeId}`;
  const goneStrokes = new Set(gone.filter((op) => op.kind === "draw").map(strokeOf));
  const open = new Set();
  for (const op of removed) {
    if (op.kind !== "draw" || !goneStrokes.has(strokeOf(op))) continue;
    if (op.end) open.delete(strokeOf(op));
    else open.add(strokeOf(op));
  }
  const near = [];
  for (let i = 0; i < rest.length && open.size; i += 1) {
    const op = rest[i];
    if (op.kind === "fill") {
      if (layers.has(layerKeyOf(op))) near.push(op);
      continue;
    }
    if (op.kind !== "draw" || !open.has(strokeOf(op))) continue;
    near.push(op);
    if (op.end) open.delete(strokeOf(op));
  }
  return { removed, rest, gone: (op) => goneSet.has(op), near };
}

const asPlain = (map) => [...map.entries()].map(([id, roots]) => [id, [...roots].sort((a, b) => a - b)]).sort((a, b) => a[0] - b[0]);

test("the ledger's grid finds exactly the fills inside a box, through appends, front trims and removals", () => {
  const rand = lcg(4242);
  for (let run = 0; run < 25; run += 1) {
    const ledger = createFillLedger(layerKeyOf, frameIdOf);
    let history = [];
    for (let step = 0; step < 40; step += 1) {
      const more = randomHistory(rand, 1 + Math.floor(rand() * 30)).map((op) => ({ ...op, opId: op.opId + step * 1000 + run * 100000 }));
      for (const op of more) {
        history.push(op);
        ledger.append(op);
      }
      if (rand() < 0.4 && history.length > 6) {
        const removed = history.splice(0, 1 + Math.floor(rand() * 6));
        ledger.trim(removed);
      }
      if (rand() < 0.3) {
        // Fills dropped from the middle (the trim's dependency drop).
        const gone = new Set(history.filter((op) => op.kind === "fill" && rand() < 0.2));
        history = history.filter((op) => !gone.has(op));
        ledger.remove(gone);
      }
      for (let q = 0; q < 6; q += 1) {
        const boxes = [];
        const copies = 1 + Math.floor(rand() * 3);
        for (let c = 0; c < copies; c += 1) {
          const x0 = rand() * W * 1.1 - W * 0.05;
          const y0 = rand() * H * 1.1 - H * 0.05;
          const big = rand() < 0.2;
          boxes.push({ x0, y0, x1: x0 + (big ? rand() * W : rand() * 400), y1: y0 + (big ? rand() * H : rand() * 400) });
        }
        if (rand() < 0.1) boxes.push({ x0: Number.NaN, y0: 0, x1: W, y1: H }); // reads nothing, as `holds` would
        if (rand() < 0.1) boxes.push(undefined); // a copy with no box
        for (const layer of ["f0|L0", "f0|L1", "f0|L9"]) {
          const got = ledger.fillsInside(layer, boxes).map((op) => op.opId).sort((a, b) => a - b);
          const want = history
            .filter((op) => isFill(op) && layerKeyOf(op) === layer && boxes.some((box) => box && holds(box, op)))
            .map((op) => op.opId);
          assert.deepEqual(got, want, `run ${run} step ${step} ${layer}`);
        }
      }
      // The books stay right after removals too.
      const readable = history.filter(isFill);
      assert.equal(ledger.fillCount, readable.length);
      assert.deepEqual(ledger.fillsOn(new Set(["f0|L0", "f0|L1"])).map((op) => op.opId).sort((a, b) => a - b), readable.map((op) => op.opId));
      assert.equal(ledger.cost("f0").fills, readable.length, "every stored fill op counts, recolours too");
      assert.equal(ledger.hasFillsOn(new Set(["f0|L1"])), readable.some((op) => op.layerId === "L1"));
    }
  }
});

test("a removal keeps the ledger on the safe side of a fresh one: never cheaper, never a recolour a fresh ledger refuses", () => {
  const rand = lcg(99);
  for (let run = 0; run < 60; run += 1) {
    const ledger = createFillLedger(layerKeyOf, frameIdOf);
    let history = randomHistory(rand, 80);
    history.forEach((op) => ledger.append(op));
    for (let step = 0; step < 6; step += 1) {
      const gone = new Set(history.filter((op) => op.kind === "fill" && rand() < 0.3));
      history = history.filter((op) => !gone.has(op));
      ledger.remove(gone);
      const fresh = createFillLedger(layerKeyOf, frameIdOf);
      history.forEach((op) => fresh.append(op));
      const a = ledger.cost("f0");
      const b = fresh.cost("f0");
      assert.ok(a.total >= b.total - 1e-9 && a.big >= b.big - 1e-9, `run ${run} step ${step}: ${JSON.stringify(a)} vs fresh ${JSON.stringify(b)}`);
      assert.equal(a.fills, b.fills);
      // What a replay of the history floods (fillReplayPlan) never costs more than the ledger says.
      const plan = fillReplayPlan(history, layerKeyOf);
      const replay = fillFrameCost(history.filter((op) => isFill(op) && !plan.skip.has(op)).map(normalizeFillOp));
      assert.ok(replay.total <= a.total + 1e-9, `run ${run} step ${step}: replay ${replay.total} > ledger ${a.total}`);
      // A recolour claim the kept ledger accepts, a fresh one accepts too (it may refuse more).
      const last = history.filter((op) => op.kind === "fill").at(-1);
      if (last && isFill(last)) {
        const claim = { ...last, chain: 1, color: "#000000", opId: 999999 };
        if (ledger.isChain(claim)) assert.equal(fresh.isChain(claim), true, `run ${run} step ${step}: chain`);
      }
      // Appending after a removal still keeps every count right.
      const more = randomHistory(rand, 10).map((op) => ({ ...op, opId: op.opId + 10000 * (step + 1) + run * 1000000 }));
      for (const op of more) {
        history.push(op);
        ledger.append(op);
      }
      assert.equal(ledger.fillCount, history.filter(isFill).length);
    }
  }
});

test("the trim's grid lookup gives exactly fillDependents' answer (strokes as a whole, mid-stroke fills, mirrored copies)", () => {
  const rand = lcg(2026);
  let compared = 0;
  let leaning = 0;
  for (let run = 0; run < 300; run += 1) {
    const history = randomHistory(rand, 60 + Math.floor(rand() * 120));
    const cut = 1 + Math.floor(rand() * Math.min(25, history.length - 1));
    const { removed, rest, gone, near } = trimLists(rand, history, cut);
    const ledger = createFillLedger(layerKeyOf, frameIdOf);
    rest.forEach((op) => ledger.append(op));
    const inNear = new Set(near);
    const later = ledger.fillsOn(new Set(["f0|L0", "f0|L1"])).filter((op) => !inNear.has(op));
    const want = fillDependents([removed, near, later], gone, layerKeyOf);
    const got = fillDependentsAfter([removed, near], gone, layerKeyOf, (layer, boxes) => ledger.fillsInside(layer, boxes));
    assert.deepEqual(asPlain(got), asPlain(want), `run ${run}`);
    compared += 1;
    leaning += want.size;
  }
  assert.ok(leaning > 100, `the random rooms really had fills leaning on trimmed ops (${leaning} over ${compared} trims)`);
  // A fill the lists hold is judged where it stands, never again by the grid:
  // poured mid-stroke outside what the stroke had drawn so far, it stays.
  const settings = { brush: "marker", size: 6, color: "#000000", opacity: 1 };
  const first = { kind: "draw", strokeId: "ring", userId: "u", layerId: "L0", points: [{ x: 100, y: 100 }, { x: 120, y: 100 }], settings, opId: 1 };
  const midFill = { ...randomFill(lcg(1), 2), x: 950, y: 950, box: [900, 900, 100, 100], n: 50, layerId: "L0" };
  const rest = { kind: "draw", strokeId: "ring", userId: "u", layerId: "L0", points: [{ x: 1200, y: 1200 }], end: true, opId: 3 };
  const ledger = createFillLedger(layerKeyOf, frameIdOf);
  [midFill, rest].forEach((op) => ledger.append(op));
  const goneFirst = (op) => op === first;
  assert.equal(fillDependents([[first], [midFill, rest]], goneFirst, layerKeyOf).size, 0);
  assert.equal(fillDependentsAfter([[first], [midFill, rest]], goneFirst, layerKeyOf, (layer, boxes) => ledger.fillsInside(layer, boxes)).size, 0);
  // ...while the same fill poured after the stroke ended goes with it.
  const afterFill = { ...midFill, opId: 4 };
  ledger.append(afterFill);
  assert.deepEqual([...fillDependentsAfter([[first], [midFill, rest]], goneFirst, layerKeyOf, (layer, boxes) => ledger.fillsInside(layer, boxes)).keys()], [4]);
});

test("ten thousand tiny fills: a trimmed stroke reads only the fills near it (N1)", () => {
  // The re-verification room: 10,000 one-pixel fills spread over the top of
  // the page, small strokes in the bottom half. Each trimmed stroke used to
  // walk all 10,000; now it reads the few cells its box covers.
  const ledger = createFillLedger(layerKeyOf, frameIdOf);
  const fills = [];
  for (let i = 0; i < 10000; i += 1) {
    const x = 20 + ((i * 7) % 3960);
    const y = 20 + ((Math.floor((i * 7) / 3960) * 3) % 1150);
    fills.push({ kind: "fill", v: 1, x, y, color: "#e53935", opacity: 1, tolerance: 0.16, box: [x, y, 1, 1], n: 1, e: 4, layerId: "L0", userId: "u", opId: 100000 + i });
  }
  fills.forEach((op) => ledger.append(op));
  let examined = 0;
  const counting = (layer, boxes) => {
    const found = ledger.fillsInside(layer, boxes);
    examined += found.length;
    return found;
  };
  const strokes = Array.from({ length: 2000 }, (_, i) => ({
    kind: "draw", strokeId: `s${i}`, userId: "u", layerId: "L0", end: true, opId: i + 1,
    points: [{ x: 50 + ((i * 37) % 3900), y: 1300 + ((i * 53) % 1150) }, { x: 58 + ((i * 37) % 3900), y: 1306 + ((i * 53) % 1150) }],
    settings: { brush: "marker", size: 6, color: "#1e88e5", opacity: 1 },
  }));
  const t0 = performance.now();
  for (const stroke of strokes) {
    const leaning = fillDependentsAfter([[stroke], []], (op) => op === stroke, layerKeyOf, counting);
    assert.equal(leaning.size, 0);
  }
  const indexed = performance.now() - t0;
  const t1 = performance.now();
  for (const stroke of strokes.slice(0, 200)) fillDependents([[stroke], [], fills], (op) => op === stroke, layerKeyOf);
  const walked = ((performance.now() - t1) / 200) * 2000;
  console.log(`2,000 trimmed strokes over 10,000 fills: grid ${indexed.toFixed(1)} ms, walking every fill ~${walked.toFixed(0)} ms`);
  assert.equal(examined, 0, "no fill lies inside these strokes, and none was even returned");
  assert.ok(indexed * 10 < walked, `the grid is far cheaper than the walk (${indexed.toFixed(1)} vs ~${walked.toFixed(0)} ms)`);
  assert.ok(indexed < 400, `2,000 trims take well under a second (${indexed.toFixed(1)} ms)`);
});

test(`a frame holds at most ${FILL_OPS_PER_FRAME} fill ops, recolours and hidden ones included (N1)`, () => {
  assert.ok(FILL_OPS_PER_FRAME >= 500 && FILL_OPS_PER_FRAME <= 2000);
  const tiny = { box: [0, 0, 1, 1] };
  assert.deepEqual(fillBudgetVerdict({ total: 0, big: 0, fills: FILL_OPS_PER_FRAME - 1 }, [tiny]), { ok: true, reason: null });
  assert.deepEqual(fillBudgetVerdict({ total: 0, big: 0, fills: FILL_OPS_PER_FRAME }, [tiny]), { ok: false, reason: "fill_full" }, "one more tiny fill is refused, saying nothing fits");
  assert.deepEqual(fillBudgetVerdict({ total: 0, big: 0, fills: FILL_OPS_PER_FRAME }, [], 1), { ok: false, reason: "fill_full" }, "so is a recolour (no pages, one more op)");
  assert.equal(fillBudgetVerdict({ total: 0, big: 0 }, [tiny]).ok, true, "a cost without a count (older callers) still works");
  assert.equal(fillBudgetVerdict({ total: FILL_PAGES_PER_FRAME + 1, big: 7, fills: 10 }, [], 1).ok, true, "a recolour still costs no pages, however full of pages the frame is");
  assert.equal(fillBudgetVerdict({ total: 0, big: 0, fills: 0 }, Array(FILL_OPS_PER_FRAME + 1).fill(tiny)).ok, false, "a batch (a duplicated layer) counts as a whole");
  // The ledger counts every stored fill op of the frame: recolours (free in
  // pages) and fills a moderator hid (the ledger reads all ops) alike.
  const ledger = createFillLedger(layerKeyOf, frameIdOf);
  const base = { kind: "fill", v: 1, x: 5, y: 5, color: "#ff0000", opacity: 1, tolerance: 0.16, box: [0, 0, 10, 10], n: 100, layerId: "L0" };
  ledger.append({ ...base, opId: 1 });
  ledger.append({ ...base, color: "#00ff00", chain: 1, opId: 2 });
  ledger.append({ ...base, frameId: "f1", opId: 3 });
  assert.deepEqual(ledger.cost("f0"), { total: 100 / (W * H), big: 0, fills: 2 });
  assert.equal(ledger.cost("f1").fills, 1);
  const plan = ledger.plan([{ ...base, color: "#0000ff", chain: 1, opId: 4 }, { ...base, x: 6, opId: 5 }]);
  assert.equal(plan.chained, 1);
  assert.equal(plan.counted.length, 1);
  assert.equal(plan.fills, 2);
});
