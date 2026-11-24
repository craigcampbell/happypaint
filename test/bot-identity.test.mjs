// Paint bot identity: author ids, labels, and the names saved for the bots.
//
//   node --test test/bot-identity.test.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BOTS } from "../src/data/bots.js";
import {
  BOT_ID_PREFIX,
  BOT_STROKE_PREFIX,
  GAME_BOT_SUFFIX,
  botFromUserId,
  botLabel,
  botUserId,
  isBotId,
  isBotStrokeId,
  isGameBotId,
  isReservedBotName,
} from "../src/utils/botIdentity.js";

test("bot ids round-trip for the four characters", () => {
  assert.equal(BOT_ID_PREFIX, "bot:");
  assert.equal(GAME_BOT_SUFFIX, ":messy");
  assert.deepEqual(BOTS.map((bot) => bot.id), ["pip", "fern", "momo", "zed"]);
  for (const bot of BOTS) {
    const plain = botUserId(bot.id);
    const game = botUserId(bot.id, true);
    assert.equal(plain, `bot:${bot.id}`);
    assert.equal(game, `bot:${bot.id}:messy`);
    assert.equal(isBotId(plain), true);
    assert.equal(isBotId(game), true);
    assert.equal(isGameBotId(plain), false);
    assert.equal(isGameBotId(game), true);
    assert.deepEqual(botFromUserId(plain), {
      charId: bot.id, name: `${bot.name} the bot`, color: bot.tag, game: false,
    });
    assert.deepEqual(botFromUserId(game), {
      charId: bot.id, name: `${bot.name} the bot`, color: bot.tag, game: true,
    });
  }
  assert.deepEqual(botFromUserId("bot:pip"), { charId: "pip", name: "Pip the bot", color: "#d93a22", game: false });
});

test("a person's session id is never a bot id", () => {
  for (const id of ["umwu0j5e71", "u1", "", "robot:pip", "Bot:pip", " bot:pip", null, undefined, 7, {}, ["bot:pip"]]) {
    assert.equal(isBotId(id), false, String(id));
    assert.equal(isGameBotId(id), false, String(id));
    assert.equal(botFromUserId(id), null, String(id));
  }
  // The prefix alone marks a bot author, but only the four characters resolve.
  assert.equal(isBotId("bot:nobody"), true);
  assert.equal(botFromUserId("bot:nobody"), null);
  assert.equal(botFromUserId("bot:nobody:messy"), null);
  assert.equal(botFromUserId("bot:"), null);
  assert.equal(botFromUserId("bot::messy"), null);
  assert.equal(isGameBotId("u1:messy"), false);
});

test("botLabel always ends with the word bot, once", () => {
  assert.equal(botLabel("Pip"), "Pip the bot");
  assert.equal(botLabel("Buddy bot"), "Buddy bot");
  assert.equal(botLabel("Pip the bot"), "Pip the bot");
  assert.equal(botLabel("Paint Bot"), "Paint Bot");
  assert.equal(botLabel("  Fern  "), "Fern the bot");
  // "Abbot" only contains the letters: it is not the word.
  assert.equal(botLabel("Abbot"), "Abbot the bot");
  for (const bot of BOTS) {
    assert.match(botLabel(bot.name), / the bot$/);
    assert.equal(botLabel(botLabel(bot.name)), botLabel(bot.name));
  }
});

test("names that read like a bot's are reserved", () => {
  const reserved = [
    // The table in the spec (5.1).
    "Pip the bot", "Paint Bot", "b o t", "B0T", "R0b0t", "Bot3000", "CoolBot", "Robot Rita", "Drawesome Team", "Fernbot",
    // Every bot's own label, and the plain words.
    ...BOTS.map((bot) => `${bot.name} the bot`),
    ...BOTS.map((bot) => `${bot.name}bot`),
    "bot", "BOT", "Bots", "robot", "ROBOTS", "paintbot", "Paint bots", "MessyBot", "messy bots", "Drawesome", "drawesome",
    // Spelled around the edges.
    "B.O.T", "b-o-t", "_bot_", "bot!", "the bot", "Zed The Bot", "ZedTheBot", "pip_the_b0t", "Helper Bot", "bot 7",
    "Cool B0t", "R0B0T5", "Momo B07", "DRAWESOME!",
    // Full-width letters, accents, invisible characters and look-alike letters.
    "\uff42\uff4f\uff54", "b\u00f3t", "b\u200bot", "bo\u200dt", "b\u043et", "\u0432\u043e\u0442",
    // The robot face, small capitals, letters with a stroke, more look-alike digits and sign letters.
    "Pip \u{1f916}", "\u{1f916}", "Mia\u{1f916}",
    "\u1d18\u026a\u1d18 \u1d1b\u029c\u1d07 \u0299\u1d0f\u1d1b", "\u0299\u1d0f\u1d1b", "\u0280\u1d0f\u0299\u1d0f\u1d1b Rita",
    "Pip the b\u00f8t", "B\u00d8T", "Pip the 6ot", "Pip the 8ot", "Zed the 607", "bo+", "b\u04e9t", "\u0180o\u0167",
    "\u{1f171}\u{1f17e}\u{1f163}", "\u{1f1e7}\u{1f1f4}\u{1f1f9}",
  ];
  for (const name of reserved) {
    assert.equal(isReservedBotName(name), true, `${JSON.stringify(name)} should be reserved`);
  }
});

test("ordinary names are not reserved", () => {
  const fine = [
    // The table in the spec (5.1).
    "Abbot", "Talbot", "Botany", "Robin", "Fern", "Pip", "Botticelli",
    // The other characters' plain names, and everyday names near the words.
    "Momo", "Zed", "Mia", "Neon Fox", "Bottle", "Robota", "Sabot", "Roberta", "Bo", "Bob", "Bob07", "TALBOT",
    "Paint Fan", "Messy Mia", "Draw Some", "Awesome Sam", "Rob", "Otto", "Tobi", "Ziggy 3000", "Zo\u00eb", "\u041c\u0438\u0448\u0430",
    "Bj\u00f8rn", "S\u00f8ren", "Mia 68", "Sam 2006", "Tom+Mia", "Abb\u00f8t", "\u1d0d\u026a\u1d00", "Rob 8", "Fox \u{1f98a}", "Kai \u{1f1ef}\u{1f1f5}",
    "", "   ",
  ];
  for (const name of fine) {
    assert.equal(isReservedBotName(name), false, `${JSON.stringify(name)} should be allowed`);
  }
});

test("isReservedBotName never throws on odd input", () => {
  for (const value of [null, undefined, 0, 42, {}, [], true, "\ud800", "x".repeat(5000)]) {
    assert.equal(typeof isReservedBotName(value), "boolean");
  }
});

test("no generated guest name is reserved", () => {
  // The join path falls back to a generated guest name when a reserved name is
  // asked for, so the generator itself must never produce one.
  const source = readFileSync(new URL("../server.js", import.meta.url), "utf8");
  const list = (name) => {
    const match = source.match(new RegExp(`const ${name} = \\[([^\\]]+)\\]`));
    assert.ok(match, `${name} not found in server.js`);
    return [...match[1].matchAll(/'([^']+)'/g)].map((entry) => entry[1]);
  };
  const adjectives = list("GUEST_ADJECTIVES");
  const animals = list("ANIMAL_NAMES");
  assert.ok(adjectives.length >= 10 && animals.length >= 10);
  for (const adjective of adjectives) {
    for (const animal of animals) {
      assert.equal(isReservedBotName(`${adjective} ${animal}`), false, `${adjective} ${animal}`);
      assert.equal(isReservedBotName(`${adjective} ${animal}7`), false, `${adjective} ${animal}7`);
    }
  }
});

test("a bot's stroke ids are told from a browser's", () => {
  assert.equal(BOT_STROKE_PREFIX, "bot-");
  assert.equal(isBotStrokeId("bot-mi3k2a1f-1"), true);
  assert.equal(isBotStrokeId("bot-"), true);
  // What the studio makes: the time in base 36, a dash, six random characters.
  for (const at of [Date.now(), Date.UTC(2020, 0, 1), Date.UTC(2090, 0, 1)]) {
    assert.equal(isBotStrokeId(`${at.toString(36)}-bot-xy`), false);
  }
  assert.equal(isBotStrokeId("Bot-1"), false, "another id altogether: it cannot meet a bot's stroke");
  assert.equal(isBotStrokeId(" bot-1"), false);
  assert.equal(isBotStrokeId("robot-1"), false);
  for (const other of [null, undefined, 7, {}, ["bot-1"]]) {
    assert.equal(isBotStrokeId(other), false);
  }
});
