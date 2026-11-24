// The play-Drops reward for a finished game round (src/utils/economy.js).
//
//   node --test test/game-drops.test.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import test from "node:test";

// economy.js imports its neighbours without an extension: register the lab's
// resolve hook before importing it (as test/bot-doodles.test.mjs does).
register("../scripts/lab/node-esm-hooks.mjs", import.meta.url);
const { describeLedgerSource, earnDropsForGameRound, earnDropsForQuest } = await import("../src/utils/economy.js");

const fresh = () => ({ ledger: [], questReceipts: [] });

test("a round is rewarded once, however often the result arrives", () => {
  const start = fresh();
  const once = earnDropsForGameRound(start, "messy-bots", "mbround1", 3);
  assert.notEqual(once, start);
  assert.equal(once.ledger.length, 1);
  assert.equal(once.ledger[0].amount, 3);
  assert.equal(once.ledger[0].source, "game_earn");
  assert.equal(once.ledger[0].direction, "credit");
  assert.equal(once.ledger[0].source_id, "messy-bots:mbround1");
  assert.equal(once.wallet.drops_balance, 3);
  assert.deepEqual(once.questReceipts, ["messy-bots:mbround1"]);

  const twice = earnDropsForGameRound(once, "messy-bots", "mbround1", 3);
  assert.equal(twice, once, "the same round gives back the same state");

  const next = earnDropsForGameRound(once, "messy-bots", "mbround2", 1);
  assert.equal(next.ledger.length, 2);
  assert.equal(next.wallet.drops_balance, 4);
});

test("the amount is kept between 1 and 3", () => {
  const amountFor = (amount) => earnDropsForGameRound(fresh(), "messy-bots", `r${String(amount)}`, amount).ledger[0].amount;
  assert.equal(amountFor(1), 1);
  assert.equal(amountFor(2), 2);
  assert.equal(amountFor(3), 3);
  assert.equal(amountFor(99), 3);
  assert.equal(amountFor(-5), 1);
  assert.equal(amountFor(2.4), 2);
  assert.equal(earnDropsForGameRound(fresh(), "messy-bots", "default").ledger[0].amount, 2);
});

test("a round without a game or a round id earns nothing", () => {
  const start = fresh();
  assert.equal(earnDropsForGameRound(start, "", "r1", 3), start);
  assert.equal(earnDropsForGameRound(start, "messy-bots", "", 3), start);
  assert.equal(earnDropsForGameRound(start, "messy-bots", null, 3), start);
});

test("the receipt list stays at 50 and is shared with quest rewards", () => {
  let state = fresh();
  for (let i = 0; i < 60; i += 1) {
    state = earnDropsForGameRound(state, "messy-bots", `round${i}`, 1);
  }
  assert.equal(state.questReceipts.length, 50);
  assert.equal(state.questReceipts[0], "messy-bots:round59");
  assert.equal(state.ledger.length, 60);

  // A quest reward lands in the same list and is still paid once.
  const quest = earnDropsForQuest(state, "set", "mission", 3);
  assert.equal(quest.questReceipts.length, 50);
  assert.equal(quest.questReceipts[0], "set:mission");
  assert.equal(earnDropsForQuest(quest, "set", "mission", 3), quest);
  // The newest receipt pushed the oldest round out; the newest rounds are kept.
  assert.ok(quest.questReceipts.includes("messy-bots:round59"));
  assert.ok(!quest.questReceipts.includes("messy-bots:round10"));
});

test("the wallet's activity list names the reward", () => {
  assert.equal(describeLedgerSource({ source: "game_earn" }), "Game reward");
  assert.equal(describeLedgerSource({ source: "quest_earn" }), "Quest reward");
});
