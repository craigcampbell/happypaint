// Per-device input preferences (src/utils/inputPrefs.js), stored in the one
// happypaint:input-prefs:v1 key.
// Run: node --test test/input-prefs.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_INPUT_PREFS,
  INPUT_PREFS_STORAGE_KEY,
  loadInputPrefs,
  normalizeInputPrefs,
  saveInputPrefs,
} from "../src/utils/inputPrefs.js";

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
  };
}

test("penTips defaults to 0, the three-step hint", () => {
  assert.equal(DEFAULT_INPUT_PREFS.penTips, 0);
  assert.equal(normalizeInputPrefs(undefined).penTips, 0);
  assert.equal(normalizeInputPrefs({}).penTips, 0);
});

test("penTips keeps 0, 1 and 2", () => {
  for (const stage of [0, 1, 2]) {
    assert.equal(normalizeInputPrefs({ penTips: stage }).penTips, stage);
  }
});

test("penTips turns anything else into 0", () => {
  for (const bad of [3, -1, "2", null, 1.5, true, NaN, {}, "x"]) {
    assert.equal(normalizeInputPrefs({ penTips: bad }).penTips, 0, `penTips ${JSON.stringify(bad)}`);
  }
});

test("penTips survives a save and load in the existing key, beside the other fields", () => {
  const storage = memoryStorage();
  saveInputPrefs({ hand: "left", touch: "pen", pressure: "both", penSeen: true, palmTipShown: true, penTips: 2 }, storage);
  assert.deepEqual([...storage.map.keys()], [INPUT_PREFS_STORAGE_KEY]);
  assert.equal(INPUT_PREFS_STORAGE_KEY, "happypaint:input-prefs:v1");
  assert.deepEqual(loadInputPrefs(storage), { hand: "left", touch: "pen", pressure: "both", penSeen: true, palmTipShown: true, penTips: 2 });
});

test("prefs saved before penTips existed load with the hint at stage 0", () => {
  const storage = memoryStorage();
  storage.setItem(INPUT_PREFS_STORAGE_KEY, JSON.stringify({ hand: "left", touch: "auto", pressure: "size", penSeen: true, palmTipShown: false }));
  const prefs = loadInputPrefs(storage);
  assert.equal(prefs.penTips, 0);
  assert.equal(prefs.hand, "left");
  assert.equal(prefs.penSeen, true);
});

test("blocked storage gives defaults", () => {
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.deepEqual(loadInputPrefs(blocked), { ...DEFAULT_INPUT_PREFS });
  saveInputPrefs({ penTips: 1 }, blocked); // best effort: no throw
});
