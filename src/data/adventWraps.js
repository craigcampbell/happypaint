// Wrapping paper for the 25 advent doors (docs/specs/advent.md 6.3): a winter
// palette (pine, cranberry, gold, sky, plum, cream, navy), one pattern each,
// a small tilt so the easels look hand-placed. The day number sits on a cream
// gift tag in dark ink, so it always reads (far above 4.5:1). Pure data.
//
//   paper    the paper colour
//   ink      the pattern colour on it
//   ribbon   ribbon and bow
//   pattern  stripes | dots | stars | checks | zigzag | snowflakes | plaid | swirls
//   tilt     degrees, -3..3

export const WRAP_PATTERNS = ["stripes", "dots", "stars", "checks", "zigzag", "snowflakes", "plaid", "swirls"];
export const TAG_FILL = "#fffaf0";
export const TAG_INK = "#26291f";

const PINE = "#1f5a43";
const CRANBERRY = "#a8243a";
const RED = "#c8372d";
const GOLD = "#e3b23c";
const SKY = "#6aa6c8";
const PLUM = "#6b3a6e";
const CREAM = "#f6ecd6";
const NAVY = "#23395b";
const MINT = "#9fd3bd";
const BLUSH = "#eeb1ae";
const WHITE = "#fffdf7";

export const ADVENT_WRAPS = Object.freeze([
  { paper: RED, ink: "#f39b92", ribbon: GOLD, pattern: "stripes", tilt: -2 },
  { paper: PINE, ink: WHITE, ribbon: RED, pattern: "dots", tilt: 2 },
  { paper: SKY, ink: WHITE, ribbon: CRANBERRY, pattern: "snowflakes", tilt: -1 },
  { paper: PLUM, ink: GOLD, ribbon: CREAM, pattern: "stars", tilt: 3 },
  { paper: CREAM, ink: RED, ribbon: PINE, pattern: "checks", tilt: -3 },
  { paper: NAVY, ink: "#9cc3e6", ribbon: GOLD, pattern: "zigzag", tilt: 1 },
  { paper: GOLD, ink: "#fff3c4", ribbon: RED, pattern: "plaid", tilt: -2 },
  { paper: CRANBERRY, ink: BLUSH, ribbon: WHITE, pattern: "swirls", tilt: 2 },
  { paper: MINT, ink: WHITE, ribbon: RED, pattern: "dots", tilt: -1 },
  { paper: NAVY, ink: WHITE, ribbon: SKY, pattern: "snowflakes", tilt: 3 },
  { paper: RED, ink: WHITE, ribbon: PINE, pattern: "checks", tilt: -2 },
  { paper: CREAM, ink: PINE, ribbon: CRANBERRY, pattern: "stripes", tilt: 1 },
  { paper: PINE, ink: GOLD, ribbon: GOLD, pattern: "stars", tilt: -3 },
  { paper: BLUSH, ink: WHITE, ribbon: PLUM, pattern: "zigzag", tilt: 2 },
  { paper: SKY, ink: NAVY, ribbon: WHITE, pattern: "plaid", tilt: -1 },
  { paper: PLUM, ink: "#d9a8dc", ribbon: GOLD, pattern: "swirls", tilt: 3 },
  { paper: GOLD, ink: RED, ribbon: PINE, pattern: "dots", tilt: -2 },
  { paper: CRANBERRY, ink: WHITE, ribbon: GOLD, pattern: "snowflakes", tilt: 1 },
  { paper: MINT, ink: PINE, ribbon: CRANBERRY, pattern: "stripes", tilt: -3 },
  { paper: NAVY, ink: GOLD, ribbon: RED, pattern: "stars", tilt: 2 },
  { paper: CREAM, ink: SKY, ribbon: NAVY, pattern: "zigzag", tilt: -1 },
  { paper: RED, ink: GOLD, ribbon: WHITE, pattern: "plaid", tilt: 3 },
  { paper: PINE, ink: MINT, ribbon: RED, pattern: "swirls", tilt: -2 },
  { paper: SKY, ink: WHITE, ribbon: GOLD, pattern: "checks", tilt: 1 },
  // Day 25: gold paper, a red ribbon and the big bow.
  { paper: GOLD, ink: "#fff1b8", ribbon: RED, pattern: "stars", tilt: 0, big: true },
]);
