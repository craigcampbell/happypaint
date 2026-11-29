// Words for sketchbook name suggestions ("sunny_otter_42"), docs/specs/sketchbook.md 15.4.
// Curated for children: nature, animals, space, colours and weather; no body
// words, no brand names, nothing that reads as a real name or a place. Every
// word is at most 7 letters so adjective_noun_NN always fits the 20-character
// handle. Shared by the server (suggestions) and nothing else; every suggestion
// still passes the full handle rules before it is offered.

export const SKETCHBOOK_ADJECTIVES = Object.freeze([
  "sunny", "brave", "tiny", "happy", "jolly", "zippy", "fluffy", "gentle", "bouncy", "breezy",
  "bright", "calm", "cheery", "clever", "cozy", "curious", "dapper", "dreamy", "eager", "fancy",
  "fizzy", "frosty", "giddy", "golden", "goofy", "grand", "humble", "jazzy", "kind", "lively",
  "lucky", "merry", "mighty", "misty", "nimble", "noble", "peppy", "plucky", "polite", "proud",
  "quick", "quiet", "rosy", "rusty", "shiny", "silly", "snowy", "snug", "speedy", "spry",
  "starry", "steady", "stormy", "sunlit", "super", "swift", "tidy", "twinkly", "wavy", "wise",
  "witty", "zesty", "amber", "azure", "coral", "cosmic", "crimson", "dusky", "emerald", "indigo",
  "ivory", "jade", "lilac", "lunar", "magenta", "maple", "minty", "ochre", "olive", "orange",
  "pastel", "peachy", "pearly", "plum", "purple", "rainbow", "ruby", "saffron", "scarlet", "silver",
  "solar", "teal", "violet", "velvet", "zany", "arty", "bubbly", "chirpy", "comfy", "crafty",
  "daring", "doodly", "dotty", "glowy", "inky", "keen", "loopy", "mellow", "painty", "perky",
  "quirky", "sparkly", "spotty", "stripy", "swirly", "toasty", "wiggly", "woolly", "zigzag", "chilly",
]);

export const SKETCHBOOK_NOUNS = Object.freeze([
  "otter", "comet", "maple", "panda", "koala", "badger", "falcon", "fox", "gecko", "heron",
  "hippo", "lemur", "llama", "lynx", "moose", "newt", "owl", "parrot", "pelican", "penguin",
  "puffin", "quail", "rabbit", "raven", "robin", "salmon", "seal", "sparrow", "squid", "tiger",
  "toucan", "turtle", "walrus", "whale", "wombat", "yak", "zebra", "dolphin", "dragon", "unicorn",
  "acorn", "aspen", "bamboo", "birch", "blossom", "breeze", "brook", "cactus", "canyon", "cedar",
  "clover", "cloud", "coral", "crystal", "daisy", "desert", "dune", "fern", "forest", "garden",
  "geyser", "glacier", "harbor", "hill", "island", "lagoon", "lily", "meadow", "mango", "moss",
  "orchid", "pebble", "petal", "pine", "poppy", "prairie", "rain", "reef", "river", "sprout",
  "stone", "thistle", "tulip", "valley", "willow", "asteroid", "aurora", "galaxy", "meteor", "moon",
  "nebula", "orbit", "planet", "quasar", "rocket", "saturn", "star", "sun", "crayon", "brush",
  "pencil", "easel", "palette", "doodle", "sketch", "canvas", "inkpot", "marker", "pastel", "chalk",
  "kite", "lantern", "muffin", "noodle", "pickle", "pretzel", "waffle", "biscuit", "cookie", "button",
]).filter((word) => word.length <= 7);
