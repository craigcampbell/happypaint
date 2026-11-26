/* eslint-env node */
// Fill fix round 3, D1 and D3: the room's fill ledger (server/fillLedger.js)
// keeps what a frame's fills cost and whether a recolour claim holds, op by
// op, so the server never reads the whole history to weigh a fill. It must
// always agree with reading the whole history (fillReplayPlan over every op,
// hidden ones too), and a replay of the visible ops must never cost more than
// it counts (hidden fills count, so hide, fill again, restore cannot pass the
// frame's budget).
//
//   node --test test/fill-ledger.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import { FILL_BIG_PAGES_PER_FRAME, fillBudgetVerdict, fillFrameCost, fillReplayPlan, normalizeFillOp } from "../src/utils/fill.js";
import { createFillLedger } from "../server/fillLedger.js";

// ---- The fill ledger ------------------------------------------------------------

const layerKeyOf = (op) => `${op.frameId}|${op.layerId}`;
const frameIdOf = (op) => op.frameId;
const BOXES = [
  [0, 0, 4000, 2500], // a whole page: big
  [100, 100, 900, 800], // big (over 5% of the page)
  [2000, 1000, 300, 200], // small
  [10, 10, 40, 40], // small
];

// What reading the whole list says: each frame's cost (every op counts,
// hidden or not), as fillFrameCost over the fills fillReplayPlan floods.
function referenceCost(ops, frameId) {
  const plan = fillReplayPlan(ops, layerKeyOf);
  const fills = ops.filter((op) => op.kind === "fill" && op.frameId === frameId && !plan.skip.has(op)).map(normalizeFillOp).filter(Boolean);
  return fillFrameCost(fills);
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

function randomOps(rand, count, start = 0) {
  const ops = [];
  let lastFill = null;
  for (let i = 0; i < count; i += 1) {
    const frameId = rand() < 0.7 ? "f0" : "f1";
    const layerId = rand() < 0.6 ? "L0" : "L1";
    const opId = start + i + 1;
    const roll = rand();
    if (roll < 0.45) {
      ops.push({ kind: "draw", strokeId: `s${opId}`, end: true, points: [], frameId, layerId, opId });
    } else if (roll < 0.55) {
      ops.push({ kind: "shape", tool: "rect", start: { x: 0, y: 0 }, end: { x: 9, y: 9 }, frameId, layerId, opId });
    } else if (roll < 0.62) {
      ops.push({ kind: "fill", v: 9, x: 1, y: 1, frameId, layerId, opId }); // a fill no consumer can read: paints nothing
    } else if (roll < 0.8 && lastFill) {
      // A recolour claim: true when the fill just before it on that layer has the same pixels.
      const same = rand() < 0.75;
      ops.push({ ...lastFill, color: rand() < 0.5 ? "#ff0000" : "#00ff00", chain: 1, n: same ? lastFill.n : lastFill.n + 1, frameId: same ? lastFill.frameId : frameId, layerId: same ? lastFill.layerId : layerId, opId });
      lastFill = ops.at(-1);
    } else {
      const box = BOXES[Math.floor(rand() * BOXES.length)];
      const fill = { kind: "fill", v: 1, x: box[0], y: box[1], color: "#123456", opacity: 1, tolerance: 0.16, box, n: Math.max(1, Math.floor(box[2] * box[3] * 0.6)), frameId, layerId, opId };
      if (rand() < 0.2) fill.chain = 1; // a claim with nothing (or something else) before it
      ops.push(fill);
      lastFill = fill;
    }
  }
  return ops;
}

test("the fill ledger agrees with reading the whole history, through appends and front trims", () => {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let run = 0; run < 40; run += 1) {
    const ledger = createFillLedger(layerKeyOf, frameIdOf);
    let history = [];
    let opSeq = 0;
    for (let step = 0; step < 30; step += 1) {
      // Append a few ops, sometimes trim the front (the history cap).
      const more = randomOps(rand, 1 + Math.floor(rand() * 6), opSeq);
      opSeq += more.length;
      for (const op of more) {
        // The candidate check the server makes before it stores a fill.
        if (op.kind === "fill" && normalizeFillOp(op)) {
          const plan = fillReplayPlan([...history, op], layerKeyOf);
          assert.equal(ledger.isChain(op), plan.skip.has(op), `run ${run} step ${step}: chain verdict for op ${op.opId}`);
        }
        history.push(op);
        ledger.append(op);
      }
      if (rand() < 0.4 && history.length > 4) {
        const removed = history.splice(0, 1 + Math.floor(rand() * Math.min(8, history.length - 1)));
        ledger.trim(removed);
      }
      for (const frameId of ["f0", "f1"]) {
        const want = referenceCost(history, frameId);
        const got = ledger.cost(frameId);
        assert.ok(near(got.total, want.total) && near(got.big, want.big), `run ${run} step ${step} ${frameId}: ${JSON.stringify(got)} vs ${JSON.stringify(want)}`);
        const readable = history.filter((op) => op.kind === "fill" && op.frameId === frameId && normalizeFillOp(op));
        assert.deepEqual(ledger.fillsOfFrame(frameId).map((op) => op.opId).sort((a, b) => a - b), readable.map((op) => op.opId));
      }
      const keys = new Set(["f0|L0", "f1|L1"]);
      assert.deepEqual(
        ledger.fillsOn(keys).map((op) => op.opId).sort((a, b) => a - b),
        history.filter((op) => op.kind === "fill" && keys.has(layerKeyOf(op)) && normalizeFillOp(op)).map((op) => op.opId),
      );
      assert.equal(ledger.fillCount, history.filter((op) => op.kind === "fill" && normalizeFillOp(op)).length);
      // A planned batch (a duplicated layer's copies) counts what appending it would.
      const batch = randomOps(rand, 5, opSeq + 1000);
      const counted = ledger.plan(batch).counted;
      const after = [...history, ...batch];
      const plan = fillReplayPlan(after, layerKeyOf);
      assert.equal(counted.length, batch.filter((op) => op.kind === "fill" && normalizeFillOp(op) && !plan.skip.has(op)).length);
    }
    // Same answers as a ledger built from scratch.
    const fresh = createFillLedger(layerKeyOf, frameIdOf);
    history.forEach((op) => fresh.append(op));
    for (const frameId of ["f0", "f1"]) assert.deepEqual(fresh.cost(frameId), ledger.cost(frameId));
    history = null;
  }
});

test("a replay of the visible ops never costs more than the ledger counts with hidden fills in (D3)", () => {
  let seed = 11;
  const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let run = 0; run < 200; run += 1) {
    const history = randomOps(rand, 40);
    const ledger = createFillLedger(layerKeyOf, frameIdOf);
    history.forEach((op) => ledger.append(op));
    const visible = history.filter(() => rand() < 0.7);
    for (const frameId of ["f0", "f1"]) {
      const shown = referenceCost(visible, frameId);
      const all = ledger.cost(frameId);
      assert.ok(shown.total <= all.total + 1e-9 && shown.big <= all.big + 1e-9, `run ${run} ${frameId}: visible ${JSON.stringify(shown)} > counted ${JSON.stringify(all)}`);
    }
  }
});

test("hide, fill again, restore cannot take a frame past its budget: hidden fills still count (D3)", () => {
  const ledger = createFillLedger(layerKeyOf, frameIdOf);
  const page = (opId) => ({ kind: "fill", v: 1, x: 5, y: 5, color: "#00aa00", opacity: 1, tolerance: 0.16, box: [0, 0, 4000, 2500], n: 9000000, frameId: "f0", layerId: "L0", opId });
  let opId = 0;
  for (let i = 0; i < FILL_BIG_PAGES_PER_FRAME; i += 1) {
    ledger.append(page((opId += 1)));
    ledger.append({ kind: "draw", strokeId: `x${opId}`, end: true, points: [], frameId: "f0", layerId: "L0", opId: (opId += 1) });
  }
  // A moderator hides all six: the ledger does not care, the next big fill is still refused.
  const next = page(999);
  assert.equal(fillBudgetVerdict(ledger.cost("f0"), ledger.plan([next]).counted).ok, false);
});
