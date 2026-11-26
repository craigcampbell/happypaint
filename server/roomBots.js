// Paint bots in rooms: the server paints ordinary draw ops for the four shared
// characters (src/data/bots.js).
//
// The rules this module exists to keep:
//   - a bot is never a person: it lives in room.bots, never in room.users, and
//     nothing here touches a head count, room.lastActivity or presence;
//   - a bot's author id starts with "bot:" (the server stamps author ids, so a
//     person can never carry one) and its visible name says it is a bot;
//   - a bot only ever paints on empty space (server/botCanvas.js);
//   - bot ops never inflate a public number: the counts people see are
//     people's ops only (peopleOpCount).
//
// The first part of this file is plain functions with no state of their own.
// server.js calls them while it is still loading, before any engine exists.
// The second part, createRoomBots, is the engine: one ticker for the whole
// server, a job runner that draws strokes at a human pace, and the hooks
// server.js calls.

import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { performance } from 'node:perf_hooks';
import { BOTS } from '../src/data/bots.js';
import { BOT_STROKE_PREFIX, botLabel, botUserId, isBotId, isGameBotId } from '../src/utils/botIdentity.js';
import { samplePenPath } from '../src/utils/penPath.js';
import {
  CELL, FIRST_SLOT, FREE, GRID_H, GRID_W, MESS, PAGE_H, PAGE_W, PAINT,
  advanceBuilder, createGrid, createGridBuilder, discIsMessOrFree, discIsOwn, freeWindows,
  markOp, opBoundsIn, paintRadius, releaseSlot, reserveBox,
} from './botCanvas.js';
import {
  DOODLES, DOODLE_BOX, DOODLE_MAX_ROT, DOODLE_SPACING, SPEEDS, WANDER_BOX,
  brushSettings, doodleBrush, isSkinLikeHex, placeStrokes, seeded, timeStroke, wanderLine,
} from './botDoodles.js';
import { createMessyBots } from './messyBots.js';

// ---- The numbers the engine runs on (spec section 8.1) ---------------------------

const TICK_MS = 100; // one interval for the whole server
const GRID_BUDGET_MS = 4; // grid building per tick, for all rooms together
const MAX_ACTIVE_ROOMS = 40; // rooms that have bots or a grid at one time
// One visitor's share of those rooms, so nobody can take them all: a room
// counts for every person in it, and a room gets bots as long as at least one
// person in it is under both numbers.
const MAX_ROOMS_PER_DEVICE = 2; // per person key (an account, or a browser's device key)
const MAX_ROOMS_PER_ADDRESS = 12; // per network (networkOf: an IPv4 address or an IPv6 /64; a classroom shares one)
const MAX_OPEN_STROKES = 12; // buffered bot strokes open at once, site-wide
const BATCH_MS = 240; // drawing time carried by one op
const MAX_BATCH_POINTS = 400;
const MAX_STROKE_MS = 6000; // a stroke is planned to last at most this long
const MAX_STROKE_POINTS = 2000;
const STALL_MS = 3000; // a stroke that could not send for this long is closed, not resumed
const CAP_HEADROOM = 64; // ops kept free under the history cap for closing ops
const CURSOR_GAP_MS = 125; // a bot sends at most 8 cursor messages a second
const HEARTBEAT_MS = 3000; // a resting bot's cursor, so its name tag stays up
const LINGER_MS = 9000; // ... for this long after it last drew, then the tag goes
const KEEP_GRID_MS = 30_000; // an asked-for grid is kept this long with nothing to do
// How close a person's op may come before a bot stops: the job's box grown by
// this many px (for a painter job: the box of the stroke being drawn).
const YIELD_REACH = { doodle: 150, mess: 60, painter: 60 };
const MAX_YIELD_SPLITS = 8; // times one painter stroke is cut by people drawing beside it
const MAX_GAP_SPLITS = 24; // times one stroke is cut by paint lying across it
const PEN_UP_MS = [250, 700]; // pause between two strokes of one job
const PAINTER_DELAY_MS = [400, 900]; // before a painter job's first stroke
// Load shedding: the ticker's own lateness, as a moving average.
const LATE_HIGH_MS = 60;
const LATE_HIGH_FOR_MS = 2000;
const LATE_LOW_MS = 20;
const LATE_LOW_FOR_MS = 10_000;

// What enqueueBotPainting accepts. The strokes may come from a model, so
// every number is checked before any work is done.
const PAINTER = Object.freeze({
  brushes: new Set(['marker', 'crayon', 'paint', 'pencil']),
  maxStrokes: 120,
  maxStrokeNodes: 40,
  maxStrokePoints: MAX_STROKE_POINTS,
  maxNodes: 1200,
  maxPoints: 12_000, // declared points plus the estimate for node strokes
  pointsPerNode: 150,
  minSize: 2,
  maxSize: 80,
  minArea: 100,
  maxHandle: 600,
  maxCoordinate: 1e6,
  warmArea: 300_000, // px squared of skin-like colour (3% of the page)
  minSpeed: 0.6,
  maxSpeed: 2.4,
  speed: 1.3,
  capMargin: 512, // ops a job must leave free under the history cap
  botOpsCeiling: 2000, // bot ops one private room may hold
});
// Doodle mode (spec 5.4, "Doodle step"): how many bots, how often, how much.
// A private room is one whose host switched doodle bots on; a public room is a
// featured room while the admin switch is on.
const DOODLE = Object.freeze({
  private: Object.freeze({
    bots: (people) => (people <= 1 ? 3 : people === 2 ? 2 : 1),
    gapMs: [35_000, 80_000], // between two doodles of one bot
    firstMs: [5000, 10_000], // the first doodle after a person arrives or the toggle goes on
    maxBotOps: 1200, // bot ops the room's history may hold
    opsPerMinute: 90,
    historyShare: 0.6, // no new doodle once the history is this full
  }),
  public: Object.freeze({
    bots: (people) => (people <= 2 ? 2 : people <= 5 ? 1 : 0),
    gapMs: [45_000, 100_000],
    firstMs: [8000, 15_000],
    maxBotOps: 400,
    opsPerMinute: 45,
    historyShare: 0.5,
  }),
});
const DOODLE_NAMES = Object.freeze(Object.keys(DOODLES));
const DOODLE_RING = 2; // empty cells kept on every side of a doodle's box (50 px)
const DOODLE_OPS_SPARE = 40; // more ops than any one doodle stores
const WANDER_SHARE = 0.12; // doodles that are a meandering line instead of a shape
const STAGGER_MS = [6000, 14_000]; // each further bot's first doodle comes this much later
const TURN_MS = [1500, 4000]; // look again this soon when it was not this bot's turn
const PEOPLE_MARGIN_PX = 320; // bots keep this far from where a person painted ...
const PEOPLE_MARGIN_MS = 12_000; // ... in the last 12 seconds
const NEAR_PAINT_PX = [150, 600]; // a doodle likes to sit this far from the nearest paint
const START_VIEW = Object.freeze({ x: 950, y: 590, w: 2100, h: 1320 }); // what a new visitor's screen shows
const MAX_PLANS_PER_TICK = 1; // doodles placed in one tick, on the whole site
const WAIT_POLL_MS = 1000; // how often rooms that are waiting for bots are looked at
const REST_MS = 600_000; // bots stay away this long after a moderation event
const HOME_QUIET_MS = 30 * 60_000; // ... and this long after being sent home from a public room

const PAINTER_NAME = /^[A-Za-z][A-Za-z ]{0,22}$/;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

const BOT_BY_ID = new Map(BOTS.map((bot) => [bot.id, bot]));
const NO_SETTINGS = Object.freeze({ publicRoomBots: false, botsPaused: false });
const NO_PREFS = Object.freeze({ doodle: false, gameRoom: false, soloKey: null });

// Stroke ids are unique across rooms, authors and engines in this process:
// every client keys an open stroke by its id alone.
let strokeCounter = 0;

// ---- A room's saved bot settings ------------------------------------------------

const SOLO_KEY = /^[0-9a-f]{32}$/;

/**
 * The one persisted bot field of a room, `botPrefs`, read from anything:
 *   doodle    the private-room host switched doodle bots on
 *   gameRoom  the room was made by "Play Messy Bots" (shows the start card)
 *   soloKey   32 hex characters: only the device that made the room may enter
 *             (soloGuestDoor), or null
 * Anything missing or malformed is off.
 */
export function normalizeBotPrefs(value) {
  const source = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    doodle: source.doodle === true,
    gameRoom: source.gameRoom === true,
    soloKey: typeof source.soloKey === 'string' && SOLO_KEY.test(source.soloKey) ? source.soloKey : null,
  };
}

// ---- Counting people's ops, not bots' -------------------------------------------

function countBotOps(history) {
  let count = 0;
  for (const op of history) {
    if (op && isBotId(op.userId)) {
      count += 1;
    }
  }
  return count;
}

/**
 * How many ops in room.history a bot drew.
 *
 * A live room's history is replaced wholesale by clears, wipes and moderation
 * (each bumps room.historyGen) and changed in place only by the op push and
 * the front trim. So the count is kept on the room (room.botOps) and is exact
 * while room.botOpsGen === room.historyGen: the engine adds one per bot op it
 * stores and noteTrimmedOps takes off what a trim removed. After a
 * replacement it is counted again, once. A plain object read from disk has no
 * historyGen and is counted every time.
 */
export function botOpsIn(room) {
  if (!room || !Array.isArray(room.history)) {
    return 0;
  }
  if (typeof room.historyGen !== 'number') {
    return countBotOps(room.history);
  }
  if (room.botOpsGen !== room.historyGen || typeof room.botOps !== 'number') {
    room.botOps = countBotOps(room.history);
    room.botOpsGen = room.historyGen;
  }
  return room.botOps;
}

/** Ops in the room that people drew: what every public number and the idle lifetime use. */
export function peopleOpCount(room) {
  if (!room || !Array.isArray(room.history)) {
    return 0;
  }
  return Math.max(0, room.history.length - botOpsIn(room));
}

/** The front trim took `removed` off the start of room.history: keep the bot-op count exact. */
export function noteTrimmedOps(room, removed) {
  // Nothing to keep exact when no bot op is counted, or when the count is
  // stale anyway (botOpsIn counts again the next time it is asked).
  if (!room || !room.botOps || room.botOpsGen !== room.historyGen) {
    return;
  }
  const gone = countBotOps(removed);
  if (gone > 0) {
    room.botOps = Math.max(0, room.botOps - gone);
  }
}

/**
 * Split op ids into people's and bots', in history order and in one pass:
 * { people: number[], bots: number[] }. Ids that are not in the history are
 * in neither list.
 */
export function splitBotOps(room, opIds) {
  const wanted = opIds instanceof Set ? opIds : new Set(opIds || []);
  const people = [];
  const bots = [];
  if (!room || !Array.isArray(room.history) || wanted.size === 0) {
    return { people, bots };
  }
  for (const op of room.history) {
    if (op && wanted.has(op.opId)) {
      (isBotId(op.userId) ? bots : people).push(op.opId);
    }
  }
  return { people, bots };
}

// ---- A Messy Bots round the server never got to finish ---------------------------

/**
 * Repair a stored history after a crash in the middle of a Messy Bots round.
 *
 * A finished round removes its own ops, so an op by a game bot ("bot:*:messy")
 * can only be in a stored history when the process died mid-round. When there
 * is none this returns the SAME array. Otherwise it returns a copy without
 *   (a) every op by a game bot, and
 *   (b) every eraser op a person made after the first of them, unless that
 *       eraser stroke had already begun before it (a rub from before the
 *       round is kept whole),
 * which is what the end of a round would have removed: the page comes back
 * as it was, plus what people painted.
 */
export function dropCrashedRoundOps(history) {
  if (!Array.isArray(history)) {
    return history;
  }
  const first = history.findIndex((op) => op && isGameBotId(op.userId));
  if (first < 0) {
    return history;
  }
  const strokeKey = (op) => `${op.userId}:${op.strokeId}`;
  // Each person's stroke that began before the round, and the brush of every
  // stroke (an op of the old settings-once protocol carries none of its own).
  const before = new Set();
  const brushes = new Map();
  const brushOf = (op) => {
    const key = strokeKey(op);
    if (op.settings && typeof op.settings === 'object') {
      brushes.set(key, op.settings.brush);
    }
    return brushes.get(key);
  };
  for (let index = 0; index < first; index += 1) {
    const op = history[index];
    if (op && op.kind === 'draw') {
      before.add(strokeKey(op));
      brushOf(op);
    }
  }
  const kept = history.slice(0, first);
  for (let index = first; index < history.length; index += 1) {
    const op = history[index];
    if (!op) {
      continue;
    }
    if (isGameBotId(op.userId)) {
      continue;
    }
    if (op.kind === 'draw' && !isBotId(op.userId) && brushOf(op) === 'eraser' && !before.has(strokeKey(op))) {
      continue;
    }
    kept.push(op);
  }
  return kept;
}

// ---- A visitor's network ------------------------------------------------------------

/**
 * The network an address counts for when the rooms with bots are shared out.
 * An IPv4 address stands for one home, school or phone and is kept whole. An
 * IPv6 customer is handed a /64 at least and a device may use any address in
 * it, so IPv6 is counted by its first 64 bits ("2001:db8:1:2::/64"): counted
 * singly, one line could hold every place by changing its address. An
 * IPv4-mapped IPv6 address counts as its IPv4 address. Anything that is not
 * an address is returned trimmed, as it came.
 */
export function networkOf(address) {
  const text = String(address ?? '').trim().toLowerCase().split('%')[0];
  if (isIP(text) !== 6) {
    return text; // an IPv4 address, or nothing that is an address
  }
  // Write it out as eight groups of 16 bits: a dotted tail becomes two
  // groups, and "::" as many zero groups as are missing.
  let body = text;
  const dotted = body.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (dotted) {
    const [b0, b1, b2, b3] = dotted.slice(1).map(Number);
    body = `${body.slice(0, dotted.index)}${(b0 * 256 + b1).toString(16)}:${(b2 * 256 + b3).toString(16)}`;
  }
  const [left, right] = body.split('::');
  const head = left ? left.split(':') : [];
  const rest = right ? right.split(':') : [];
  const missing = body.includes('::') ? Math.max(0, 8 - head.length - rest.length) : 0;
  const groups = [...head, ...new Array(missing).fill('0'), ...rest].map((group) => parseInt(group, 16));
  if (groups.length !== 8 || groups.some((group) => !(group >= 0 && group <= 0xffff))) {
    return text;
  }
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `${groups.slice(0, 4).map((group) => group.toString(16)).join(':')}::/64`;
}

// ---- The solo practice room -------------------------------------------------------

/**
 * What a solo Messy Bots room stores instead of the device key that opened
 * it: the first 32 hex characters of sha256('solo-room:<CODE>:<device key>').
 * Salted with the room code, so two rooms made by one device cannot be linked
 * from their files, and the key itself is never written anywhere.
 */
export function soloKeyFor(roomCode, deviceKey) {
  return createHash('sha256').update(`solo-room:${roomCode}:${deviceKey}`).digest('hex').slice(0, 32);
}

/**
 * The door of a solo room: null when this is not one (no key stored, or the
 * room has an owner: an owned room is never solo), 'open' for the device that
 * made it, 'closed' for everybody else, a missing device key included.
 */
export function soloGuestDoor(room, deviceKey) {
  const stored = room && room.botPrefs ? room.botPrefs.soloKey : null;
  if (typeof stored !== 'string' || !SOLO_KEY.test(stored) || room.ownerProfileId) {
    return null;
  }
  if (typeof deviceKey !== 'string' || !deviceKey) {
    return 'closed';
  }
  const offered = Buffer.from(soloKeyFor(room.code, deviceKey));
  return timingSafeEqual(offered, Buffer.from(stored)) ? 'open' : 'closed';
}

// ---- Where bots may run ------------------------------------------------------------

/**
 * The one predicate: null when paint bots may run in this room, else why not
 * ('room_kind' or 'locked'). Asked again on every engine tick and before
 * every action, so a room that changes kind loses its bots within a tick.
 *
 * Bots run only on a plain single-layer drawing page: a private room, or a
 * featured public room. Never where the page has rules or structure of its
 * own (a coloring sheet, a flag, a sketchbook or storybook page, a film, a
 * game, ink-only, finger paint, an orchestra, quests, symmetry, the daily
 * challenge), and never in an artist studio or a user-made public room.
 */
export function botBlockReason(room, { isFeatured, isFlagRoom, inkEnforcedFor }) {
  if (!room) return 'room_kind';
  const priv = room.audience === 'friends';
  if (!priv && !(room.audience === 'kid_safe' && isFeatured(room.code))) return 'room_kind';
  if (room.locked) return 'locked';
  if (room.sheetId) return 'room_kind'; // coloring sheet, photo, AI sheet, flag
  if (room.sketchbook || room.storybook?.enabled) return 'room_kind';
  if (room.animationEnabled || !Array.isArray(room.frames) || room.frames.length !== 1) return 'room_kind';
  const layers = room.frames[0].layers || [];
  if (layers.length !== 1 || layers[0].locked || layers[0].visible === false) return 'room_kind';
  if (room.gameEnabled || room.phoneEnabled) return 'room_kind';
  if (room.inkOnly || room.inktober === true || inkEnforcedFor(room)) return 'room_kind';
  if (room.fingerPaint || room.orchestraEnabled || room.quests || room.productionId) return 'room_kind';
  if (room.symmetry && room.symmetry.mode !== 'none') return 'room_kind';
  if (room.code === 'DAILY' || isFlagRoom(room.code)) return 'room_kind';
  return null;
}

// ---- Small helpers for the engine ------------------------------------------------------

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function between(rnd, [min, max]) {
  return min + rnd() * (max - min);
}

function grow(box, by) {
  return { x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 };
}

// Does an op's bounds { x0, y0, x1, y1 } touch a box { x, y, w, h }?
function touches(bounds, box) {
  return bounds.x0 <= box.x + box.w && bounds.x1 >= box.x && bounds.y0 <= box.y + box.h && bounds.y1 >= box.y;
}

function easeInOut(t) {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function boundsOf(points) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const point of points) {
    x0 = Math.min(x0, point.x);
    y0 = Math.min(y0, point.y);
    x1 = Math.max(x1, point.x);
    y1 = Math.max(y1, point.y);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function polylineLength(points) {
  let length = 0;
  for (let i = 1; i < points.length; i += 1) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return length;
}

// No shorter than the sampled pen path: per segment, the chord plus twice
// each handle (the curve is never longer than its control polygon).
function penPathReach(nodes, closed) {
  let length = 0;
  const count = closed && nodes.length > 2 ? nodes.length : nodes.length - 1;
  for (let i = 0; i < count; i += 1) {
    const a = nodes[i];
    const b = nodes[(i + 1) % nodes.length];
    length += Math.hypot(b.x - a.x, b.y - a.y) + 2 * (Math.hypot(a.ox, a.oy) + Math.hypot(b.ox, b.oy));
  }
  return length;
}

// Is an op with this id in a history? (A history is kept in op-id order.)
function opInHistory(history, opId) {
  let lo = 0;
  let hi = history.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const value = (history[mid] && history[mid].opId) || 0;
    if (value === opId) {
      return true;
    }
    if (value < opId) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return false;
}

// How far every grid cell is from the nearest cell that is not free, in px
// (a two-pass sweep, straight steps and diagonals). All Infinity on an empty page.
function paintDistances(cells) {
  const distance = new Float32Array(GRID_W * GRID_H);
  const straight = CELL;
  const diagonal = CELL * Math.SQRT2;
  for (let index = 0; index < distance.length; index += 1) {
    distance[index] = cells[index] === FREE ? Infinity : 0;
  }
  for (let cy = 0; cy < GRID_H; cy += 1) {
    for (let cx = 0; cx < GRID_W; cx += 1) {
      const index = cy * GRID_W + cx;
      let best = distance[index];
      if (best === 0) continue;
      if (cx > 0) best = Math.min(best, distance[index - 1] + straight);
      if (cy > 0) {
        best = Math.min(best, distance[index - GRID_W] + straight);
        if (cx > 0) best = Math.min(best, distance[index - GRID_W - 1] + diagonal);
        if (cx < GRID_W - 1) best = Math.min(best, distance[index - GRID_W + 1] + diagonal);
      }
      distance[index] = best;
    }
  }
  for (let cy = GRID_H - 1; cy >= 0; cy -= 1) {
    for (let cx = GRID_W - 1; cx >= 0; cx -= 1) {
      const index = cy * GRID_W + cx;
      let best = distance[index];
      if (best === 0) continue;
      if (cx < GRID_W - 1) best = Math.min(best, distance[index + 1] + straight);
      if (cy < GRID_H - 1) {
        best = Math.min(best, distance[index + GRID_W] + straight);
        if (cx < GRID_W - 1) best = Math.min(best, distance[index + GRID_W + 1] + diagonal);
        if (cx > 0) best = Math.min(best, distance[index + GRID_W - 1] + diagonal);
      }
      distance[index] = best;
    }
  }
  return distance;
}

// A room's doodle bots, in an order that depends only on the room code: the
// same room always meets the same bots first.
function doodleOrder(code) {
  let hash = 2166136261;
  for (const char of String(code)) {
    hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  }
  const pick = seeded(hash);
  const order = BOTS.map((bot) => bot.id);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(pick() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

// Op ids as a moderation call hands them over: anything that is not a list of numbers is empty.
function cleanOpIds(opIds) {
  const ids = new Set();
  if (Array.isArray(opIds)) {
    for (const value of opIds) {
      const id = Number(value);
      if (Number.isFinite(id)) {
        ids.add(id);
      }
    }
  }
  return ids;
}

// Test knobs (spec section 9). server.js hands the environment over only
// under NODE_ENV=test, so none of these can mis-tune a real server.
function readKnobs(env) {
  const read = (name, fallback, min, max) => {
    const value = Number(env && env[name]);
    return Number.isFinite(value) && value > 0 ? clamp(value, min, max) : fallback;
  };
  return {
    tickMs: read('BOT_TICK_MS', TICK_MS, 5, 1000),
    pace: read('BOT_PACE', 1, 0.25, 200), // multiplies drawing speed, divides pauses
    messyCountdownMs: read('MESSY_COUNTDOWN_MS', 4000, 50, 60_000),
    messyRoundMs: read('MESSY_ROUND_MS', 60_000, 500, 600_000),
    messyResultMs: read('MESSY_RESULT_MS', 20_000, 100, 600_000),
    messyMaxRoomOps: read('MESSY_MAX_ROOM_OPS', 4000, 1, 1_000_000),
  };
}

function refuse(reason) {
  return { ok: false, reason };
}

/**
 * Check a painting job before any work is done (enqueueBotPainting, spec
 * 4.4). Answers { ok: false, reason } or { ok: true, plan }, where the plan
 * holds the engine's own copy of everything, so nothing the caller changes
 * afterwards can reach the job.
 */
function checkPainting(job) {
  if (!isPlainObject(job)) {
    return refuse('bad_strokes');
  }
  const character = typeof job.botId === 'string' ? BOT_BY_ID.get(job.botId) : null;
  if (!character) {
    return refuse('bad_bot');
  }
  // The label is one of the calling feature's own fixed strings: letters and
  // spaces only, so a bot can never carry words a person typed.
  if (job.name !== undefined && (typeof job.name !== 'string' || !PAINTER_NAME.test(job.name))) {
    return refuse('bad_name');
  }
  const { area } = job;
  if (!isPlainObject(area) || ![area.x, area.y, area.w, area.h].every(finiteNumber)
    || area.w < PAINTER.minArea || area.h < PAINTER.minArea
    || area.x < 0 || area.y < 0 || area.x + area.w > PAGE_W || area.y + area.h > PAGE_H) {
    return refuse('bad_area');
  }
  let speed = PAINTER.speed;
  if (job.speed !== undefined) {
    if (!finiteNumber(job.speed)) {
      return refuse('bad_strokes');
    }
    speed = clamp(job.speed, PAINTER.minSpeed, PAINTER.maxSpeed);
  }
  if (job.requestedBy != null && typeof job.requestedBy !== 'string') {
    return refuse('bad_strokes');
  }
  if (!Array.isArray(job.strokes) || job.strokes.length === 0) {
    return refuse('bad_strokes');
  }
  if (job.strokes.length > PAINTER.maxStrokes) {
    return refuse('too_large');
  }
  const strokes = [];
  let nodeCount = 0;
  let pointCount = 0;
  let opCount = 0;
  let length = 0;
  let warm = 0;
  for (const stroke of job.strokes) {
    if (!isPlainObject(stroke)) {
      return refuse('bad_strokes');
    }
    const { brush, color, size } = stroke;
    if (typeof brush !== 'string' || !PAINTER.brushes.has(brush)
      || typeof color !== 'string' || !HEX_COLOR.test(color)
      || !finiteNumber(size) || size < PAINTER.minSize || size > PAINTER.maxSize
      || (stroke.closed !== undefined && typeof stroke.closed !== 'boolean')
      || (stroke.taper !== undefined && typeof stroke.taper !== 'boolean')
      || (stroke.nodes === undefined) === (stroke.points === undefined)) {
      return refuse('bad_strokes');
    }
    const kept = { brush, color: color.toLowerCase(), size, closed: stroke.closed === true, taper: stroke.taper === true };
    let reach;
    let estimate;
    if (stroke.nodes !== undefined) {
      if (!Array.isArray(stroke.nodes) || stroke.nodes.length < 2) {
        return refuse('bad_strokes');
      }
      if (stroke.nodes.length > PAINTER.maxStrokeNodes) {
        return refuse('too_large');
      }
      kept.nodes = [];
      for (const node of stroke.nodes) {
        if (!isPlainObject(node) || !finiteNumber(node.x) || !finiteNumber(node.y)
          || node.x < area.x || node.x > area.x + area.w || node.y < area.y || node.y > area.y + area.h) {
          return refuse('bad_strokes');
        }
        const ox = node.ox === undefined ? 0 : node.ox;
        const oy = node.oy === undefined ? 0 : node.oy;
        if (!finiteNumber(ox) || !finiteNumber(oy) || Math.abs(ox) > PAINTER.maxHandle || Math.abs(oy) > PAINTER.maxHandle) {
          return refuse('bad_strokes');
        }
        kept.nodes.push({ x: node.x, y: node.y, ox, oy });
      }
      nodeCount += kept.nodes.length;
      reach = penPathReach(kept.nodes, kept.closed);
      // Whichever is larger: the flat allowance per node, or what the path can
      // really sample to.
      estimate = Math.max(PAINTER.pointsPerNode * kept.nodes.length, Math.ceil(reach / DOODLE_SPACING) + kept.nodes.length + 1);
    } else {
      if (!Array.isArray(stroke.points) || stroke.points.length < 2) {
        return refuse('bad_strokes');
      }
      if (stroke.points.length > PAINTER.maxStrokePoints) {
        return refuse('too_large');
      }
      kept.points = [];
      for (const point of stroke.points) {
        if (!isPlainObject(point) || !finiteNumber(point.x) || !finiteNumber(point.y)
          || Math.abs(point.x) > PAINTER.maxCoordinate || Math.abs(point.y) > PAINTER.maxCoordinate
          || (point.pressure !== undefined && !finiteNumber(point.pressure))) {
          return refuse('bad_strokes');
        }
        kept.points.push({
          x: Math.round(point.x * 4) / 4,
          y: Math.round(point.y * 4) / 4,
          pressure: point.pressure === undefined ? 0.5 : Math.round(clamp(point.pressure, 0.05, 1) * 100) / 100,
        });
      }
      reach = polylineLength(kept.points);
      estimate = kept.points.length;
    }
    pointCount += estimate;
    if (nodeCount > PAINTER.maxNodes || pointCount > PAINTER.maxPoints) {
      return refuse('too_large');
    }
    length += reach;
    // An op carries BATCH_MS of drawing; a slow, bendy line is assumed to move
    // at half speed. Never more ops than points, plus the closing ones.
    opCount += Math.min(estimate, Math.ceil(reach / (speed * BATCH_MS * 0.5))) + 2;
    if (isSkinLikeHex(kept.color)) {
      warm += reach * size;
    }
    strokes.push(kept);
  }
  if (warm > PAINTER.warmArea) {
    return refuse('warm_fill');
  }
  return {
    ok: true,
    plan: {
      charId: character.id,
      name: job.name === undefined ? null : job.name,
      area: { x: area.x, y: area.y, w: area.w, h: area.h },
      speed,
      strokes,
      ops: opCount,
      length,
      requestedBy: typeof job.requestedBy === 'string' && job.requestedBy ? job.requestedBy : null,
      onDone: typeof job.onDone === 'function' ? job.onDone : null,
    },
  };
}

// ---- The engine --------------------------------------------------------------------------

/**
 * One engine for the whole server.
 *
 *   createRoomBots({
 *     rooms,                      the live rooms Map
 *     enabled,                    false = ROOM_BOTS=off: no ticker, nothing starts
 *     env,                        test knobs (BOT_TICK_MS, BOT_PACE, ...), or {}
 *     settings,                   () => { publicRoomBots, botsPaused }
 *     appendRoomOp, broadcast, historyCapFor, visibleHistory, persistRoom,
 *     catchup,                    sendRoomCatchUp(ws, room, 'full'): the reload after a round
 *     recountFrameOps, invalidateRoomSnapshot, isHost, wipePersonKey,
 *     isFeatured, isFlagRoom, inkEnforcedFor, isShuttingDown, rateOk,
 *     now, random, autoStart, buildClock, log    optional, for tests
 *   })
 *
 * A room that bots are working in carries room.botRun (the grid, the running
 * jobs, where people painted lately). Every hook returns at once for a room
 * without one. Everything a bot draws is a job; a job draws one stroke at a
 * time, in timed batches, and tests every point against the grid immediately
 * before its batch is stored.
 */
export function createRoomBots(deps) {
  const enabled = deps.enabled !== false;
  const clock = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const rnd = typeof deps.random === 'function' ? deps.random : Math.random;
  const buildClock = typeof deps.buildClock === 'function' ? deps.buildClock : () => performance.now();
  const siteSettings = typeof deps.settings === 'function' ? deps.settings : () => NO_SETTINGS;
  const log = typeof deps.log === 'function' ? deps.log : (line) => console.error(line);
  const blockDeps = { isFeatured: deps.isFeatured, isFlagRoom: deps.isFlagRoom, inkEnforcedFor: deps.inkEnforcedFor };
  const knobs = readKnobs(deps.env);
  const { tickMs, pace } = knobs;
  const batchMs = BATCH_MS / pace;

  const active = new Set(); // rooms that carry a botRun
  // Rooms where doodle bots are wanted and people are present, but the bots
  // cannot be there right now (a quiet period, a full budget, a locked room,
  // too many people, the 40-room cap). Looked at once a second.
  const waiting = new Set();
  const quiet = new WeakMap(); // room -> the time until which bots stay away from it
  // room -> the history generation in which its page had no empty space left
  // for even the smallest doodle. Erasers never free a cell, so that only
  // changes when the history is replaced (a clear). Until then the doodle bots
  // stay away and the room does not hold one of the forty places.
  const full = new WeakMap();
  const waitingTold = new WeakMap(); // waiting room -> the bots_state it was last sent
  const shedding = new Set(); // rooms whose bot ops are being shed right now (shedForCap)
  let nextPollAt = 0;
  let plansLeft = MAX_PLANS_PER_TICK;
  const pendingDone = []; // painting callbacks waiting for the next tick
  const hiddenCounts = new WeakMap(); // room -> how many of its ops are hidden
  const ownRate = new Map(); // the fallback limiter's hits, when no rateOk was given
  // The Messy Bots round (server/messyBots.js) plugs in here, at the end of this function.
  const parts = { round: null };
  let timer = null;
  let stopped = false;
  let ticks = 0;
  let jobCounter = 0;
  let lastTickAt = null;
  let lateness = 0;
  let lateSince = null;
  let calmSince = null;
  let strained = false;

  const shuttingDown = () => typeof deps.isShuttingDown === 'function' && deps.isShuttingDown() === true;
  const off = () => !enabled || stopped || shuttingDown();
  const paused = () => siteSettings().botsPaused === true;
  const isHost = (room, user) => typeof deps.isHost === 'function' && deps.isHost(room, user) === true;

  function rateOk(key, max, windowMs) {
    if (typeof deps.rateOk === 'function') {
      return deps.rateOk(key, max, windowMs);
    }
    const now = clock();
    const hits = (ownRate.get(key) || []).filter((at) => now - at < windowMs);
    const ok = hits.length < max;
    if (ok) {
      hits.push(now);
    }
    if (ownRate.size > 5000) {
      ownRate.clear();
    }
    ownRate.set(key, hits);
    return ok;
  }

  function send(ws, message) {
    try {
      if (ws && ws.readyState === 1) {
        ws.send(JSON.stringify(message));
      }
    } catch {
      // The socket went away: nothing to tell it.
    }
  }

  // ---- What a room is told -------------------------------------------------------------

  // Ops a joiner would get: the history minus the hidden ones. The hidden
  // count is remembered per history and hidden generation, so asking on every
  // tick costs nothing.
  function visibleCount(room) {
    const hidden = room.hiddenOpIds;
    if (!hidden || hidden.size === 0) {
      return room.history.length;
    }
    let entry = hiddenCounts.get(room);
    if (!entry || entry.gen !== room.historyGen || entry.hiddenGen !== (room.hiddenGen || 0)) {
      let count = 0;
      for (const op of room.history) {
        if (op && hidden.has(op.opId)) {
          count += 1;
        }
      }
      entry = { gen: room.historyGen, hiddenGen: room.hiddenGen || 0, count };
      hiddenCounts.set(room, entry);
    }
    return Math.max(0, room.history.length - entry.count);
  }

  function roundActive(room) {
    const phase = room && room.messy ? room.messy.phase : null;
    return phase === 'countdown' || phase === 'playing' || phase === 'sweeping';
  }

  /** The bots_state message for a room (spec 4.2). */
  function stateOf(room) {
    const prefs = room.botPrefs || NO_PREFS;
    const priv = room.audience === 'friends';
    const site = siteSettings();
    const block = botBlockReason(room, blockDeps);
    let why = null;
    if (off()) why = 'off';
    else if (site.botsPaused === true) why = 'paused';
    else if (block) why = block;
    else if (!priv && site.publicRoomBots !== true) why = 'public_off';
    let playWhy = null;
    if (off() || !parts.round) playWhy = 'off';
    else if (site.botsPaused === true) playWhy = 'paused';
    else if (!priv) playWhy = 'not_private';
    else if (block) playWhy = block;
    else if (visibleCount(room) > knobs.messyMaxRoomOps) playWhy = 'too_big';
    const bots = [];
    if (room.bots) {
      for (const bot of room.bots.values()) {
        bots.push({ id: bot.id, name: bot.name, color: bot.color, role: bot.role });
      }
    }
    const doodle = priv ? prefs.doodle === true : block === null && site.publicRoomBots === true;
    // Doodle is on but nothing can be drawn, and why: 'full' (no empty space
    // is left on the page), 'quiet' (the bots are staying away for a while),
    // 'budget' (they have drawn all they may here), 'busy' (every place for a
    // room with bots is taken) or 'share' (the people here already have bots
    // in their other rooms).
    let restWhy = null;
    if (why === null && doodle) {
      const plan = doodlePlan(room, clock());
      if (plan.why === 'full' || plan.why === 'quiet' || plan.why === 'budget') {
        restWhy = plan.why;
      } else if (room.botRun) {
        restWhy = room.botRun.resting ? 'full' : null;
      } else if (plan.bots > 0) {
        restWhy = slotBlock(room);
      }
    }
    return {
      type: 'bots_state',
      allowed: why === null,
      why,
      doodle,
      canPlay: playWhy === null,
      playWhy,
      invite: prefs.gameRoom === true,
      solo: Boolean(prefs.soloKey) && !room.ownerProfileId,
      resting: restWhy !== null,
      restWhy,
      bots,
    };
  }

  // Tell the room its bots_state, when it differs from what was last sent.
  // `exceptId` leaves out one person (a joiner who was just told directly).
  function announce(room, exceptId = null) {
    const run = room.botRun;
    const message = stateOf(room);
    const text = JSON.stringify(message);
    if (run) {
      if (run.lastState === text) {
        return;
      }
      run.lastState = text;
    } else {
      waitingTold.set(room, text);
    }
    deps.broadcast(room.code, message, exceptId);
  }

  // ---- Rooms the engine is working in ----------------------------------------------------

  // The person key and the network address a room with bots counts for.
  function shareKeysOf(user) {
    const keys = [];
    if (typeof deps.wipePersonKey === 'function') {
      keys.push(`d:${deps.wipePersonKey(user)}`);
    }
    if (user && typeof user.ip === 'string' && user.ip) {
      keys.push(`a:${networkOf(user.ip)}`);
    }
    return keys;
  }

  /**
   * Why a room that has no bots yet cannot be given a place right now, or
   * null: 'busy' when all forty places are taken (or the people here share a
   * network address that already has its share), 'share' when everyone here
   * already has bots in two other rooms. A room nobody is in (the painting
   * API asking for a map of the page) only meets the site-wide number.
   */
  function slotBlock(room) {
    if (room.botRun) {
      return null;
    }
    if (active.size >= MAX_ACTIVE_ROOMS) {
      return 'busy';
    }
    if (!room.users || room.users.size === 0 || active.size === 0) {
      return null;
    }
    const counts = new Map();
    for (const other of active) {
      if (other === room || !other.users) {
        continue;
      }
      const seen = new Set();
      for (const user of other.users.values()) {
        for (const key of shareKeysOf(user)) {
          seen.add(key);
        }
      }
      for (const key of seen) {
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
    if (counts.size === 0) {
      return null;
    }
    let byDevice = true;
    for (const user of room.users.values()) {
      let device = 0;
      let address = 0;
      for (const key of shareKeysOf(user)) {
        if (key.startsWith('d:')) {
          device = counts.get(key) || 0;
        } else {
          address = counts.get(key) || 0;
        }
      }
      if (device < MAX_ROOMS_PER_DEVICE && address < MAX_ROOMS_PER_ADDRESS) {
        return null; // this person still has a room of their share to give
      }
      if (device < MAX_ROOMS_PER_DEVICE) {
        byDevice = false;
      }
    }
    return byDevice ? 'share' : 'busy';
  }

  function activate(room, now) {
    if (room.botRun) {
      return room.botRun;
    }
    if (slotBlock(room)) {
      return null;
    }
    if (!(room.bots instanceof Map)) {
      room.bots = new Map();
    }
    room.botRun = {
      grid: createGrid(),
      builder: createGridBuilder(),
      gen: room.historyGen, // the history generation the grid stands for
      jobs: [],
      slots: new Set(), // grid slot values held by running jobs
      pens: new Map(), // botId -> { cursorAt, idleSince, shown }
      recent: [], // where people painted lately: { x, y, at }, newest last
      rate: [], // when each bot op of the last minute was stored
      maxOpen: 1, // buffered strokes open at once here (bots take turns)
      resting: false,
      lastState: null,
      keepUntil: now + KEEP_GRID_MS,
    };
    active.add(room);
    return room.botRun;
  }

  function deactivate(room) {
    delete room.botRun;
    active.delete(room);
  }

  // A history that was replaced (a clear, a wipe, a moderation removal) takes
  // every reservation with it: running jobs end and the grid starts again.
  function syncGrid(room, run) {
    if (run.gen === room.historyGen) {
      return;
    }
    run.grid = createGrid();
    run.builder = createGridBuilder();
    run.gen = room.historyGen;
    run.resting = false;
    for (const job of [...run.jobs]) {
      endJob(room, run, job, 'canceled', 'changed');
    }
  }

  // ---- The roster and the pen -------------------------------------------------------------

  function penOf(run, bot) {
    let pen = run.pens.get(bot.id);
    if (!pen) {
      pen = { cursorAt: -Infinity, idleSince: null, shown: false };
      run.pens.set(bot.id, pen);
    }
    return pen;
  }

  // Put a character in room.bots (never in room.users). The visible name
  // always says "bot": botLabel adds " the bot" unless it already ends so.
  function addBot(room, charId, { role, name = null, game = false }) {
    const character = BOT_BY_ID.get(charId);
    const id = botUserId(charId, game);
    let bot = room.bots.get(id);
    if (!bot) {
      bot = { id, charId, name: '', color: character.tag, role, x: null, y: null };
      room.bots.set(id, bot);
    }
    bot.role = role;
    bot.name = botLabel(name || character.name);
    return bot;
  }

  function removeBot(room, bot) {
    deps.broadcast(room.code, { type: 'cursor_leave', userId: bot.id });
    room.bots.delete(bot.id);
    if (room.botRun) {
      room.botRun.pens.delete(bot.id);
    }
  }

  // The bot's labelled cursor. `force` skips the 8-a-second limit (the first
  // op of a stroke, so the name tag is always where the paint appears).
  function showCursor(room, run, bot, drawing, now, force = false) {
    if (bot.x == null || bot.y == null) {
      return;
    }
    const pen = penOf(run, bot);
    if (!force && now - pen.cursorAt < CURSOR_GAP_MS) {
      return;
    }
    pen.cursorAt = now;
    pen.shown = true;
    deps.broadcast(room.code, {
      type: 'cursor', userId: bot.id, name: bot.name, color: bot.color,
      x: bot.x / PAGE_W, y: bot.y / PAGE_H, drawing,
    });
  }

  // Bots that are not drawing: keep the name tag up for a while, then take it
  // down. A painter leaves the room's roster with it.
  function penStep(room, run, now) {
    for (const bot of [...room.bots.values()]) {
      if (run.jobs.some((job) => job.bot === bot)) {
        continue;
      }
      const pen = penOf(run, bot);
      if (pen.idleSince === null) {
        pen.idleSince = now;
      }
      if (now - pen.idleSince >= LINGER_MS) {
        if (bot.role === 'painter') {
          removeBot(room, bot);
        } else if (pen.shown) {
          pen.shown = false;
          deps.broadcast(room.code, { type: 'cursor_leave', userId: bot.id });
        }
      } else if (pen.shown && now - pen.cursorAt >= HEARTBEAT_MS) {
        showCursor(room, run, bot, false, now, true);
      }
    }
  }

  // ---- Storing a bot's op -------------------------------------------------------------------

  function nextStrokeId(now) {
    strokeCounter += 1;
    return `${BOT_STROKE_PREFIX}${Math.floor(now).toString(36)}-${strokeCounter.toString(36)}`;
  }

  // The one place a bot op is stamped and stored. It goes through the same
  // appendRoomOp as a person's op and touches nothing else: no analytics, no
  // room.lastActivity, no presence, no peak count.
  function commitBotOp(room, job, raw) {
    // CAP_HEADROOM ops are kept for closing ops, so an open stroke can always
    // be closed and stored.
    if (!raw.end && room.history.length >= deps.historyCapFor(room) - CAP_HEADROOM) {
      return null;
    }
    const op = { ...raw, layerId: job.layerId, userId: job.bot.id, opId: (room.opSeq = (room.opSeq || 0) + 1) };
    const gen = room.historyGen;
    deps.appendRoomOp(room.code, room, op, job.frameId, null); // null: nobody is excluded
    // (A public room at its cap sheds its bot ops inside that call: the history
    // is then a new one and the count is taken again when it is next asked for.)
    if (room.historyGen === gen && room.botOpsGen === gen && typeof room.botOps === 'number') {
      room.botOps += 1;
    }
    return op;
  }

  function noteBotOp(run, now) {
    run.rate.push(now);
    if (run.rate.length > 512) {
      run.rate = run.rate.filter((at) => now - at < 60_000);
    }
  }

  // Store one batch of a stroke. Returns the op, or null when the room has no
  // room left for it.
  function commit(room, run, job, stroke, points, end, now) {
    const raw = { kind: 'draw', strokeId: stroke.id, points, settings: stroke.settings };
    if (end) {
      raw.end = true;
    }
    const op = commitBotOp(room, job, raw);
    if (!op || job.ended) {
      return op;
    }
    const first = stroke.sent === 0;
    stroke.sent += 1;
    stroke.lastOpAt = now;
    stroke.lastOpId = op.opId;
    stroke.gen = room.historyGen;
    if (end) {
      stroke.closed = true;
    }
    job.ops.push(op);
    noteBotOp(run, now);
    const last = points[points.length - 1];
    if (last) {
      job.bot.x = last.x;
      job.bot.y = last.y;
      showCursor(room, run, job.bot, true, now, first);
    }
    if (job.onOp) {
      job.onOp(op);
    }
    return op;
  }

  // Close a stroke that has sent something: one last op with no points and
  // end: true, so every client lands its buffer and no stored stroke is left
  // open. It is stored when the stroke's ops are still in the history, and
  // only relayed when a clear took them (a cleared room holds no bot op).
  // `store`: true, false (say nothing: the room is going away) or 'relay'
  // (tell the clients, store nothing: the stroke's ops are being removed).
  function closeStroke(room, run, job, stroke, store = true) {
    job.stroke = null;
    if (stroke.sent === 0 || stroke.closed) {
      return;
    }
    stroke.closed = true;
    if (!store) {
      return;
    }
    const raw = { kind: 'draw', strokeId: stroke.id, points: [], settings: stroke.settings, end: true };
    if (store !== 'relay' && (stroke.gen === room.historyGen || opInHistory(room.history, stroke.lastOpId))) {
      const op = commitBotOp(room, job, raw);
      if (op) {
        job.ops.push(op);
        noteBotOp(run, clock());
      }
    } else {
      deps.broadcast(room.code, { type: 'op', op: { ...raw, layerId: job.layerId, userId: job.bot.id } });
    }
  }

  // ---- Jobs -----------------------------------------------------------------------------------
  //
  // | kind    | reserves        | a point is drawn when        | paint in the way      | a person's op nearby            |
  // | doodle  | box + reach     | its disc is on its own cells | close, abandon        | box + 150: close, abandon       |
  // | mess    | box + reach     | its disc is on its own cells | close, the job ends   | box + 60: close, the job ends   |
  // | painter | area + reach    | its disc is on its own cells | close, skip, carry on | the open stroke + 60: close,    |
  // |         |                 |                              | as a new stroke       | carry on as a new stroke        |
  // | erase   | nothing         | its disc is on mess or free  | close, skip, carry on | nothing (an eraser is not       |
  // |         |                 | cells                        | as a new stroke       | buffered)                       |
  //
  // "reach" is the job's widest paintRadius rounded up to whole cells, so a
  // point at the very edge of the box still has its whole brush on the job's
  // own cells. When a job ends, its ops are marked on the grid (PAINT, or MESS
  // for a mess job) and what is left of the reservation is released.

  function freeSlot(run) {
    for (let slot = FIRST_SLOT; slot <= 255; slot += 1) {
      if (!run.slots.has(slot)) {
        return slot;
      }
    }
    return 0;
  }

  /**
   * Start a job in a room whose grid is built. `spec`:
   *   kind       'doodle' | 'mess' | 'erase' | 'painter'
   *   bot        the roster entry (addBot) that draws it
   *   box        world rect { x, y, w, h } the job draws in
   *   strokes    [{ brush, color, size, points | nodes, closed, taper }], world px
   *   clip       drop points outside this rect (painter jobs), or null
   *   speed      world px per ms, before BOT_PACE
   *   pause      [min, max] ms between strokes; delayMs before the first one
   *   requestedBy, onDone, onOp, restore
   * Returns the job, or null when the room has no grid slot left.
   */
  function startJob(room, run, spec, now) {
    const eraser = spec.kind === 'erase';
    const slot = eraser ? 0 : freeSlot(run);
    if (!eraser && !slot) {
      return null;
    }
    // A bot draws one thing at a time.
    for (const other of [...run.jobs]) {
      if (other.bot === spec.bot) {
        endJob(room, run, other, 'canceled', 'superseded');
      }
    }
    let radius = 0;
    for (const stroke of spec.strokes) {
      radius = Math.max(radius, paintRadius(brushSettings(stroke.brush, stroke.color, stroke.size, 0)));
    }
    const frame = room.frames[0];
    jobCounter += 1;
    const job = {
      id: `job-${Math.floor(now).toString(36)}-${jobCounter.toString(36)}`,
      kind: spec.kind,
      bot: spec.bot,
      slot,
      grid: run.grid,
      box: spec.box,
      reach: YIELD_REACH[spec.kind] && spec.kind !== 'painter' ? grow(spec.box, YIELD_REACH[spec.kind]) : null,
      clip: spec.clip || null,
      strokes: spec.strokes,
      specAt: 0,
      pieces: [],
      stroke: null,
      speed: spec.speed > 0 ? spec.speed : SPEEDS.doodle,
      pause: spec.pause || PEN_UP_MS,
      delayMs: spec.delayMs > 0 ? spec.delayMs : 0,
      buffered: !eraser,
      stopsWhenBlocked: spec.kind === 'doodle' || spec.kind === 'mess',
      mark: eraser ? null : spec.kind === 'mess' ? MESS : PAINT,
      frameId: frame.id,
      layerId: frame.layers[0].id,
      requestedBy: spec.requestedBy || null,
      onDone: typeof spec.onDone === 'function' ? spec.onDone : null,
      onOp: typeof spec.onOp === 'function' ? spec.onOp : null,
      restore: spec.restore || null,
      ops: [],
      painted: 0,
      skipped: 0,
      started: false,
      ended: false,
    };
    if (slot) {
      run.slots.add(slot);
      reserveBox(run.grid, grow(spec.box, Math.ceil(radius / CELL) * CELL), slot);
    }
    run.jobs.push(job);
    penOf(run, spec.bot).idleSince = null;
    return job;
  }

  // May this job put its pen at (x, y) with a brush reaching r?
  function mayPaint(run, job, x, y, r) {
    return job.slot ? discIsOwn(run.grid, x, y, r, job.slot) : discIsMessOrFree(run.grid, x, y, r);
  }

  /**
   * End a job, whatever stops it. Its open stroke is closed first (stored,
   * unless `store` is false: the room itself is being dropped). The callback,
   * if any, is called exactly once, from the next tick.
   */
  function endJob(room, run, job, status, reason = null, { store = true } = {}) {
    if (job.ended) {
      return;
    }
    job.ended = true;
    try {
      if (job.stroke) {
        job.skipped += job.stroke.points.length - job.stroke.next;
        closeStroke(room, run, job, job.stroke, store);
      }
      for (const piece of job.pieces) {
        job.skipped += piece.points.length;
      }
      job.pieces = [];
    } finally {
      const at = run.jobs.indexOf(job);
      if (at >= 0) {
        run.jobs.splice(at, 1);
      }
      if (job.slot) {
        if (job.grid === run.grid) {
          // Release first: MESS only ever lands on free cells.
          releaseSlot(run.grid, job.slot);
          for (const op of job.ops) {
            markOp(run.grid, op, job.mark);
          }
        }
        run.slots.delete(job.slot);
      }
      const now = clock();
      penOf(run, job.bot).idleSince = now;
      if (job.restore && room.bots.get(job.bot.id) === job.bot) {
        job.bot.role = job.restore.role;
        job.bot.name = job.restore.name;
      }
      run.keepUntil = Math.max(run.keepUntil, now + LINGER_MS + 1000);
      if (job.onDone) {
        const result = { jobId: job.id, status, painted: job.painted, skipped: job.skipped };
        if (reason) {
          result.reason = reason;
        }
        pendingDone.push({ fn: job.onDone, result });
      }
    }
  }

  // Turn the job's next stroke into timed pieces. A pen path is sampled here,
  // one stroke at a time, never when the job is queued: one tick never pays
  // for more than one stroke.
  function expandStroke(job, spec) {
    const sampled = spec.nodes
      ? samplePenPath(spec.nodes, { closed: spec.closed === true, taper: spec.taper === true, spacing: DOODLE_SPACING })
      : spec.points;
    // Points outside the job's area are dropped; what is left of the line on
    // each side of a gap is drawn as a stroke of its own.
    const runs = [];
    if (job.clip) {
      const { x, y, w, h } = job.clip;
      let current = null;
      for (const point of sampled) {
        if (point.x >= x && point.x <= x + w && point.y >= y && point.y <= y + h) {
          if (!current) {
            current = [];
            runs.push(current);
          }
          current.push(point);
        } else {
          job.skipped += 1;
          current = null;
        }
      }
    } else {
      runs.push(sampled);
    }
    const settings = brushSettings(spec.brush, spec.color, spec.size, Math.floor(rnd() * 2147483647));
    const radius = paintRadius(settings);
    let firstOfStroke = true;
    for (const points of runs) {
      if (points.length < 2) {
        job.skipped += points.length;
        continue;
      }
      const timed = timeStroke(points, job.speed).points;
      // A stroke of more than MAX_STROKE_POINTS points, or one that would take
      // longer than MAX_STROKE_MS, is drawn as consecutive strokes that share
      // the point where they meet.
      let from = 0;
      for (let i = 1; i <= timed.length; i += 1) {
        const full = i < timed.length && i - from >= 2
          && (i - from >= MAX_STROKE_POINTS || (timed[i].t - timed[from].t) / pace > MAX_STROKE_MS);
        if (i === timed.length || full) {
          const t0 = timed[from].t;
          const piece = timed.slice(from, i).map((point) => ({ x: point.x, y: point.y, pressure: point.pressure, t: point.t - t0 }));
          job.pieces.push({ settings, radius, points: piece, bbox: boundsOf(piece), shared: from > 0, firstOfStroke });
          firstOfStroke = false;
          from = full ? i - 1 : i;
        }
      }
    }
  }

  // Line up the job's next stroke. true: job.stroke is set. false: the job has
  // nothing left. null: nothing yet, look again on the next tick.
  function nextStroke(room, run, job, now) {
    if (job.pieces.length === 0) {
      if (job.specAt >= job.strokes.length) {
        return false;
      }
      expandStroke(job, job.strokes[job.specAt]);
      job.specAt += 1;
      if (job.pieces.length === 0) {
        return null;
      }
    }
    const piece = job.pieces.shift();
    const first = piece.points[0];
    const bot = job.bot;
    const from = bot.x == null || piece.shared ? null : { x: bot.x, y: bot.y };
    // Pen up: a pause between strokes, and the time it takes to get there.
    let wait = 0;
    if (!piece.shared) {
      if (!job.started) {
        wait = job.delayMs;
      } else if (piece.firstOfStroke) {
        wait = between(rnd, job.pause) / pace;
      }
      if (from) {
        wait = Math.max(wait, Math.hypot(first.x - from.x, first.y - from.y) / (SPEEDS.travel * pace));
      }
    }
    job.started = true;
    job.stroke = {
      id: nextStrokeId(now),
      settings: piece.settings,
      radius: piece.radius,
      points: piece.points,
      bbox: piece.bbox,
      shared: piece.shared, // its first point repeats the last point of the stroke before
      next: 0, // the first point not sent yet
      sent: 0, // ops sent
      closed: false,
      lastOpId: 0,
      gen: room.historyGen,
      startAt: now + wait,
      lastOpAt: now + wait,
      travelFrom: from,
      travelAt: now,
      yields: 0,
      gaps: 0,
    };
    return true;
  }

  // Carry a cut stroke on from point `at` as a new stroke with a new id.
  function resumeStroke(job, stroke, at, now, counter) {
    job.stroke = {
      ...stroke,
      id: nextStrokeId(now),
      shared: false,
      next: at,
      sent: 0,
      closed: false,
      lastOpId: 0,
      startAt: now - stroke.points[at].t / pace, // the next point is due now
      lastOpAt: now,
      travelFrom: null,
      [counter]: stroke[counter] + 1,
    };
  }

  // Buffered bot strokes that are open right now: here, and on the whole site.
  function isOpen(job) {
    return job.buffered && job.stroke !== null && job.stroke.sent > 0 && !job.stroke.closed;
  }

  function mayOpenStroke(run) {
    let here = 0;
    for (const job of run.jobs) {
      if (isOpen(job)) {
        here += 1;
      }
    }
    if (here >= run.maxOpen) {
      return false;
    }
    let everywhere = 0;
    for (const room of active) {
      for (const job of room.botRun.jobs) {
        if (isOpen(job)) {
          everywhere += 1;
        }
      }
    }
    return everywhere < MAX_OPEN_STROKES;
  }

  // Pen up: glide to where the next stroke starts.
  function travel(room, run, job, stroke, now) {
    const bot = job.bot;
    const first = stroke.points[0];
    if (!stroke.travelFrom) {
      if (bot.x == null) {
        bot.x = first.x;
        bot.y = first.y;
      }
    } else {
      const t = easeInOut((now - stroke.travelAt) / Math.max(1, stroke.startAt - stroke.travelAt));
      bot.x = stroke.travelFrom.x + (first.x - stroke.travelFrom.x) * t;
      bot.y = stroke.travelFrom.y + (first.y - stroke.travelFrom.y) * t;
    }
    showCursor(room, run, bot, false, now);
  }

  // One step of one job: send the points whose time has come as one op.
  function advanceJob(room, run, job, now) {
    if (!job.stroke) {
      // The hard ceiling on bot ops in one room, looked at before every stroke.
      if (job.kind === 'painter' && botOpsIn(room) >= PAINTER.botOpsCeiling) {
        endJob(room, run, job, 'canceled', 'budget');
        return;
      }
      const ready = nextStroke(room, run, job, now);
      if (ready === false) {
        endJob(room, run, job, 'done');
      }
      if (!ready) {
        return;
      }
    }
    const stroke = job.stroke;
    if (now < stroke.startAt) {
      travel(room, run, job, stroke, now);
      return;
    }
    if (stroke.sent > 0 && now - stroke.lastOpAt > STALL_MS) {
      // The server stalled in the middle of this stroke: close it, do not resume it.
      job.skipped += stroke.points.length - stroke.next;
      closeStroke(room, run, job, stroke);
      return;
    }
    const elapsed = (now - stroke.startAt) * pace;
    const limit = Math.min(stroke.points.length, stroke.next + MAX_BATCH_POINTS);
    let end = stroke.next;
    while (end < limit && stroke.points[end].t <= elapsed) {
      end += 1;
    }
    if (end === stroke.next) {
      return;
    }
    const finishes = end === stroke.points.length;
    if (!finishes && now - stroke.lastOpAt < batchMs) {
      return;
    }
    if (stroke.sent === 0 && !finishes && job.buffered && !mayOpenStroke(run)) {
      // Too many strokes are open: this one waits its turn.
      stroke.startAt = now;
      stroke.lastOpAt = now;
      return;
    }
    // Every point is tested against the grid immediately before its batch is
    // stored: the batch is cut before the first point that fails.
    const batch = [];
    let blockedAt = -1;
    for (let i = stroke.next; i < end; i += 1) {
      const point = stroke.points[i];
      if (!mayPaint(run, job, point.x, point.y, stroke.radius)) {
        blockedAt = i;
        break;
      }
      batch.push({ x: point.x, y: point.y, pressure: point.pressure });
    }
    const repeated = stroke.shared && stroke.next === 0 && batch.length > 0 ? 1 : 0;
    if (blockedAt < 0) {
      const op = commit(room, run, job, stroke, batch, finishes, now);
      if (job.ended) {
        return;
      }
      if (!op) {
        endJob(room, run, job, 'canceled', 'budget'); // no room left under the history cap
        return;
      }
      job.painted += batch.length - repeated;
      stroke.next = end;
      if (finishes) {
        job.stroke = null;
      }
      return;
    }
    // Paint is in the way: close the stroke here.
    if (batch.length > 0) {
      commit(room, run, job, stroke, batch, true, now);
      if (job.ended) {
        return;
      }
      job.painted += batch.length - repeated;
      job.stroke = null;
    } else {
      closeStroke(room, run, job, stroke);
    }
    if (job.stopsWhenBlocked) {
      job.skipped += stroke.points.length - blockedAt;
      endJob(room, run, job, job.kind === 'mess' ? 'done' : 'canceled', 'blocked');
      return;
    }
    // Step over the points that are in the way, then carry on as a new stroke.
    let at = blockedAt;
    while (at < stroke.points.length && !mayPaint(run, job, stroke.points[at].x, stroke.points[at].y, stroke.radius)) {
      at += 1;
    }
    job.skipped += at - blockedAt;
    if (at < stroke.points.length && stroke.gaps < MAX_GAP_SPLITS) {
      resumeStroke(job, stroke, at, now, 'gaps');
    } else {
      job.skipped += stroke.points.length - at;
    }
  }

  // A person's op reaches this job: the bot gets out of the way NOW, before
  // the person's op is stored.
  function yieldJob(room, run, job, now) {
    if (job.kind === 'doodle') {
      endJob(room, run, job, 'canceled', 'yield'); // the rest of the doodle is abandoned
      return;
    }
    if (job.kind === 'mess') {
      endJob(room, run, job, 'done', 'yield'); // the scribble ends where it is
      return;
    }
    // A painter job: close the stroke being drawn and carry on from its next
    // point as a new stroke, so a child drawing beside the picture does not
    // cut holes in it.
    const stroke = job.stroke;
    if (!stroke || stroke.sent === 0 || stroke.closed) {
      return;
    }
    closeStroke(room, run, job, stroke);
    if (stroke.next < stroke.points.length && stroke.yields < MAX_YIELD_SPLITS) {
      resumeStroke(job, stroke, stroke.next, now, 'yields');
    } else {
      job.skipped += stroke.points.length - stroke.next;
    }
  }

  // Where a person's op makes this job yield, or null.
  function yieldBox(job) {
    if (job.kind !== 'painter') {
      return job.reach;
    }
    const stroke = job.stroke;
    if (!stroke || stroke.sent === 0 || stroke.closed) {
      return null;
    }
    // At least the stroke's own reach: wherever the two could share a pixel.
    return grow(stroke.bbox, Math.max(YIELD_REACH.painter, stroke.radius));
  }

  // ---- Bots leaving ---------------------------------------------------------------------------

  // Bots stop and leave: open strokes are closed with a stored op first, then
  // cursor_leave, then the roster entry goes, then the room is told. `only`
  // limits it to some bots.
  function sendBotsAway(room, reason, { store = true, tell = true, only = null } = {}) {
    const run = room.botRun;
    if (run) {
      for (const job of [...run.jobs]) {
        if (!only || only(job.bot)) {
          endJob(room, run, job, 'canceled', reason, { store });
        }
      }
    }
    if (room.bots) {
      for (const bot of [...room.bots.values()]) {
        if (!only || only(bot)) {
          if (tell) {
            removeBot(room, bot);
          } else {
            room.bots.delete(bot.id);
          }
        }
      }
    }
    if (tell) {
      announce(room);
    }
  }

  // Every bot leaves and the engine forgets the room.
  function quit(room, reason, options) {
    sendBotsAway(room, reason, options);
    deactivate(room);
  }

  // Something threw while working in a room: its bots go home, the room is
  // forgotten, one line is logged, every other room carries on.
  function failRoom(room, error) {
    log(`[room-bots] a room's bots were sent home after an error: ${error && error.message ? error.message : error}`);
    try {
      stopRound(room, 'paused'); // a round is finished properly: its ops leave the history
    } catch {
      // The bots still go home below.
    }
    try {
      sendBotsAway(room, 'error');
    } catch {
      // Fall through to the plain reset below.
    }
    const run = room.botRun;
    if (run) {
      for (const job of run.jobs) {
        if (!job.ended) {
          job.ended = true;
          if (job.onDone) {
            pendingDone.push({ fn: job.onDone, result: { jobId: job.id, status: 'canceled', painted: job.painted, skipped: job.skipped, reason: 'error' } });
          }
        }
      }
    }
    if (room.bots) {
      room.bots.clear();
    }
    deactivate(room);
    // Not straight back in: a room that trips the engine is left alone for a while.
    quiet.set(room, clock() + REST_MS);
    if (doodleWanted(room) && room.users && room.users.size > 0) {
      waiting.add(room);
    }
  }

  // ---- Doodle mode ---------------------------------------------------------------------------------
  //
  // One to three bots draw small line doodles on empty space while people are
  // in the room: where a private room's host switched them on, and in the
  // featured public rooms while the admin switch is on. Bots take turns (one
  // doodle at a time in a room), keep a ring of empty cells around every
  // doodle, stay away from where people are painting right now, and stop
  // adding once their budget in the room is used up.

  function doodleWanted(room) {
    if (room.audience === 'friends') {
      return Boolean(room.botPrefs && room.botPrefs.doodle === true);
    }
    return room.audience === 'kid_safe' && deps.isFeatured(room.code) === true && siteSettings().publicRoomBots === true;
  }

  function doodleMode(room) {
    return room.audience === 'friends' ? DOODLE.private : DOODLE.public;
  }

  // People, not tabs: two tabs of one browser or one account are one person.
  function peopleIn(room) {
    const size = room.users.size;
    if (size <= 1 || typeof deps.wipePersonKey !== 'function') {
      return size;
    }
    const keys = new Set();
    for (const user of room.users.values()) {
      keys.add(deps.wipePersonKey(user));
    }
    return keys.size;
  }

  /**
   * How many doodle bots belong in this room right now, and when none: why.
   *   off, unwanted, blocked, quiet, round, full   the bots leave at once
   *   budget, crowd, empty                         a bot finishes its doodle, then leaves
   */
  function doodlePlan(room, now) {
    if (off() || paused()) return { bots: 0, why: 'off' };
    if (!doodleWanted(room)) return { bots: 0, why: 'unwanted' };
    if (botBlockReason(room, blockDeps)) return { bots: 0, why: 'blocked' };
    if (now < (quiet.get(room) || 0)) return { bots: 0, why: 'quiet' };
    if (roundActive(room)) return { bots: 0, why: 'round' };
    if (full.get(room) === room.historyGen) return { bots: 0, why: 'full' };
    const mode = doodleMode(room);
    if (room.history.length >= mode.historyShare * deps.historyCapFor(room)
      || botOpsIn(room) > mode.maxBotOps - DOODLE_OPS_SPARE) {
      return { bots: 0, why: 'budget' };
    }
    const people = peopleIn(room);
    if (people === 0) return { bots: 0, why: 'empty' };
    const bots = mode.bots(people);
    return { bots, why: bots === 0 ? 'crowd' : null };
  }

  /**
   * Start doodle mode in a room if it applies there right now. When doodle is
   * wanted but cannot run yet, the room is remembered and looked at again once
   * a second. Returns true when this call made the room active.
   */
  function wake(room, now) {
    if (room.botRun) {
      waiting.delete(room);
      doodleStep(room, room.botRun, now); // the roster follows the people at once
      return false;
    }
    if (off() || !doodleWanted(room) || !room.users || room.users.size === 0) {
      waiting.delete(room);
      return false;
    }
    if (doodlePlan(room, now).bots === 0) {
      waiting.add(room);
      return false;
    }
    const run = activate(room, now);
    if (!run) {
      waiting.add(room); // every place is taken, or these people have their share: this room waits its turn
      return false;
    }
    waiting.delete(room);
    doodleStep(room, run, now); // the bots are in the roster from the first moment
    return true;
  }

  // A waiting room hears when the reason it is waiting for changes (a place
  // that was free a moment ago is taken, the page filled up, ...).
  function tellWaiting(room) {
    if (!room.users || room.users.size === 0) {
      return;
    }
    const message = stateOf(room);
    const text = JSON.stringify(message);
    if (waitingTold.get(room) === text) {
      return;
    }
    // The first look only notes what is true: whatever put the room on the
    // waiting list has just told it.
    const first = !waitingTold.has(room);
    waitingTold.set(room, text);
    if (!first) {
      deps.broadcast(room.code, message);
    }
  }

  // The engine has nothing left to do in a room: forget it, but keep an eye on
  // it while doodle bots are wanted there.
  function retire(room) {
    const last = room.botRun ? room.botRun.lastState : null;
    deactivate(room);
    if (!off() && doodleWanted(room) && room.users && room.users.size > 0) {
      waiting.add(room);
      if (last) {
        waitingTold.set(room, last); // what the room was told a moment ago
      }
    }
  }

  function pollWaiting(now) {
    if (waiting.size === 0 || now < nextPollAt) {
      return;
    }
    nextPollAt = now + WAIT_POLL_MS;
    for (const room of [...waiting]) {
      try {
        if (deps.rooms.get(room.code) !== room) {
          waiting.delete(room);
        } else if (wake(room, now)) {
          waitingTold.delete(room);
          announce(room);
        } else if (waiting.has(room)) {
          tellWaiting(room);
        } else {
          waitingTold.delete(room);
        }
      } catch (error) {
        waiting.delete(room);
        failRoom(room, error);
      }
    }
  }

  // Where a doodle of cw x ch cells may go: the top-left cell of a free window
  // (the box plus its ring), 'none' when the page has no such window, or
  // 'crowded' when the only ones are where people are painting right now.
  function findDoodleSpot(run, cw, ch, now) {
    const { grid } = run;
    const ww = cw + DOODLE_RING * 2;
    const wh = ch + DOODLE_RING * 2;
    let windows = freeWindows(grid, ww, wh);
    if (windows.length === 0) {
      return 'none';
    }
    // Stay away from where anyone painted in the last few seconds.
    const fresh = run.recent.filter((point) => now - point.at < PEOPLE_MARGIN_MS);
    if (fresh.length > 0) {
      const cells = Uint8Array.from(grid.cells);
      for (const point of fresh) {
        const cx0 = Math.max(0, Math.floor((point.x - PEOPLE_MARGIN_PX) / CELL));
        const cx1 = Math.min(GRID_W - 1, Math.floor((point.x + PEOPLE_MARGIN_PX) / CELL));
        const cy0 = Math.max(0, Math.floor((point.y - PEOPLE_MARGIN_PX) / CELL));
        const cy1 = Math.min(GRID_H - 1, Math.floor((point.y + PEOPLE_MARGIN_PX) / CELL));
        for (let cy = cy0; cy <= cy1; cy += 1) {
          cells.fill(PAINT, cy * GRID_W + cx0, cy * GRID_W + cx1 + 1);
        }
      }
      windows = freeWindows({ cells, blind: false }, ww, wh);
      if (windows.length === 0) {
        return 'crowded';
      }
    }
    // Prefer a spot near the art that is already there (not on top of it, not
    // in a far corner) and inside what a new visitor's screen shows; on an
    // empty page, the middle. Then pick at random among the best fifth.
    const distance = paintDistances(grid.cells);
    const empty = !Number.isFinite(distance[0]);
    const costs = new Float32Array(windows.length);
    const buckets = new Uint32Array(1024);
    for (let i = 0; i < windows.length; i += 1) {
      const wx = windows[i] % GRID_W;
      const wy = Math.floor(windows[i] / GRID_W);
      const x = (wx + ww / 2) * CELL;
      const y = (wy + wh / 2) * CELL;
      let cost;
      if (empty) {
        cost = Math.hypot(x - PAGE_W / 2, y - PAGE_H / 2);
      } else {
        const near = distance[Math.min(GRID_H - 1, Math.floor(y / CELL)) * GRID_W + Math.min(GRID_W - 1, Math.floor(x / CELL))];
        cost = near < NEAR_PAINT_PX[0] ? NEAR_PAINT_PX[0] - near : near > NEAR_PAINT_PX[1] ? near - NEAR_PAINT_PX[1] : 0;
        const dx = x < START_VIEW.x ? START_VIEW.x - x : x > START_VIEW.x + START_VIEW.w ? x - START_VIEW.x - START_VIEW.w : 0;
        const dy = y < START_VIEW.y ? START_VIEW.y - y : y > START_VIEW.y + START_VIEW.h ? y - START_VIEW.y - START_VIEW.h : 0;
        cost += Math.hypot(dx, dy);
      }
      costs[i] = cost;
      buckets[Math.min(1023, Math.floor(cost / 8))] += 1;
    }
    const fifth = Math.max(1, Math.ceil(windows.length / 5));
    let bucket = 0;
    for (let seen = 0; bucket < 1024; bucket += 1) {
      seen += buckets[bucket];
      if (seen >= fifth) {
        break;
      }
    }
    const limit = bucket >= 1023 ? Infinity : (bucket + 1) * 8;
    const best = [];
    for (let i = 0; i < windows.length; i += 1) {
      if (costs[i] < limit) {
        best.push(windows[i]);
      }
    }
    const index = best[Math.floor(rnd() * best.length)];
    return { wx: index % GRID_W, wy: Math.floor(index / GRID_W) };
  }

  function opsLastMinute(run, now) {
    let count = 0;
    for (const at of run.rate) {
      if (now - at < 60_000) {
        count += 1;
      }
    }
    return count;
  }

  // Plan one doodle for a bot and start drawing it. 'started'; 'none' when the
  // page has no empty space for even the smallest doodle; 'later' when it
  // could not start for a reason that passes.
  function startDoodle(room, run, bot, mode, now) {
    const character = BOT_BY_ID.get(bot.charId);
    const smallest = { w: DOODLE_BOX.min, h: DOODLE_BOX.min, wander: false };
    const tries = [];
    if (rnd() < WANDER_SHARE) {
      tries.push({ w: WANDER_BOX.w, h: WANDER_BOX.h, wander: true });
    } else {
      const size = Math.round(DOODLE_BOX.min + rnd() * (DOODLE_BOX.max - DOODLE_BOX.min));
      if (size > DOODLE_BOX.min) {
        tries.push({ w: size, h: size, wander: false });
      }
    }
    tries.push(smallest);
    let crowded = false;
    for (const shape of tries) {
      const cw = Math.ceil(shape.w / CELL);
      const ch = Math.ceil(shape.h / CELL);
      const spot = findDoodleSpot(run, cw, ch, now);
      if (spot === 'none') {
        continue;
      }
      if (spot === 'crowded') {
        crowded = true;
        continue;
      }
      // The box sits in the middle of its cells, the ring around it.
      const box = {
        x: (spot.wx + DOODLE_RING) * CELL + Math.floor((cw * CELL - shape.w) / 2),
        y: (spot.wy + DOODLE_RING) * CELL + Math.floor((ch * CELL - shape.h) / 2),
        w: shape.w,
        h: shape.h,
      };
      const brush = doodleBrush(rnd, Math.min(shape.w, shape.h));
      const placed = shape.wander
        ? wanderLine(rnd, () => true, box)
        : placeStrokes(DOODLES[DOODLE_NAMES[Math.floor(rnd() * DOODLE_NAMES.length)]](rnd), box, {
          spacing: DOODLE_SPACING,
          rot: (rnd() * 2 - 1) * DOODLE_MAX_ROT,
        });
      if (placed.length === 0) {
        continue;
      }
      const strokes = placed.map((stroke) => ({
        brush: brush.brush,
        size: brush.size,
        color: character.inks[stroke.ink === 1 ? 1 : 0],
        points: stroke.points,
      }));
      // The budgets, with this doodle's own ops counted in: an op carries
      // BATCH_MS of drawing, and every stroke may need a closing op of its own.
      let ops = 0;
      for (const stroke of strokes) {
        ops += Math.ceil(timeStroke(stroke.points, SPEEDS.doodle).durationMs / BATCH_MS) + 2;
      }
      if (botOpsIn(room) + ops > mode.maxBotOps || opsLastMinute(run, now) + ops > mode.opsPerMinute * pace) {
        return 'later';
      }
      return startJob(room, run, { kind: 'doodle', bot, box, strokes, speed: SPEEDS.doodle }, now) ? 'started' : 'later';
    }
    return crowded ? 'later' : 'none';
  }

  // The page has no empty space for even the smallest doodle, and nothing a
  // bot is drawing or holding could free any: remember that for this history.
  // The doodle bots leave at the next step and the room gives up its place
  // among the forty until the page is cleared.
  function noteFull(room, run) {
    if (run.jobs.length === 0 && run.builder.done && run.gen === room.historyGen) {
      full.set(room, room.historyGen);
    }
  }

  // The doodle step of one room's tick: who is here, and whose turn it is.
  function doodleStep(room, run, now) {
    const plan = doodlePlan(room, now);
    let state = run.doodle;
    if (!state) {
      if (plan.bots === 0) {
        return;
      }
      // next: charId -> when that bot plans its next doodle (null while it draws).
      state = { order: doodleOrder(room.code), next: new Map() };
      run.doodle = state;
    }
    const mode = doodleMode(room);
    const wanted = state.order.slice(0, plan.bots);
    const hard = plan.why === 'off' || plan.why === 'unwanted' || plan.why === 'blocked' || plan.why === 'quiet' || plan.why === 'round' || plan.why === 'full';
    // Bots that no longer belong here leave: at once when doodling is off or
    // on hold, otherwise when their doodle is finished.
    let left = false;
    for (const bot of [...room.bots.values()]) {
      if (bot.role !== 'doodle' || wanted.includes(bot.charId)) {
        continue;
      }
      const job = run.jobs.find((other) => other.bot === bot);
      if (job && !hard) {
        continue;
      }
      if (job) {
        endJob(room, run, job, 'canceled', plan.why);
      }
      removeBot(room, bot);
      state.next.delete(bot.charId);
      left = true;
    }
    if (left && room.bots.size === 0) {
      run.resting = false;
    }
    // Bots that belong here arrive. (A bot busy with a painting keeps that
    // role until the painting is done.)
    wanted.forEach((charId, index) => {
      if (room.bots.has(botUserId(charId))) {
        return;
      }
      addBot(room, charId, { role: 'doodle' });
      state.next.set(charId, now + (between(rnd, mode.firstMs) + index * between(rnd, STAGGER_MS)) / pace);
    });
    for (const charId of wanted) {
      const bot = room.bots.get(botUserId(charId));
      if (!bot || bot.role !== 'doodle') {
        continue;
      }
      if (run.jobs.some((job) => job.bot === bot)) {
        state.next.set(charId, null);
        continue;
      }
      const gap = () => now + between(rnd, mode.gapMs) / pace;
      let next = state.next.get(charId);
      if (next == null) {
        next = gap(); // it just finished a doodle
        state.next.set(charId, next);
      }
      if (now < next || !run.builder.done) {
        continue; // not yet, or the map of the page is still being drawn up
      }
      if (run.grid.blind) {
        run.resting = true; // an op the grid cannot read: nothing here can be called empty
        state.next.set(charId, gap());
        noteFull(room, run);
        continue;
      }
      // Not now: the server is strained, the room is voting on a wipe, or
      // another bot is drawing (bots take turns).
      if (strained || room.wipeReq || run.jobs.some((job) => job.buffered)) {
        state.next.set(charId, now + between(rnd, TURN_MS) / pace);
        continue;
      }
      if (plansLeft <= 0) {
        continue; // enough doodles were placed in this tick: the next one will do
      }
      plansLeft -= 1;
      const outcome = startDoodle(room, run, bot, mode, now);
      if (outcome === 'started') {
        run.resting = false;
        state.next.set(charId, null);
      } else if (outcome === 'none') {
        run.resting = true; // the bot rests and tries again after its next gap
        state.next.set(charId, gap());
        noteFull(room, run);
      } else {
        state.next.set(charId, now + between(rnd, TURN_MS) / pace);
      }
    }
  }

  // A person arrived where bots are doodling: one of them draws soon. At most
  // once per shortest gap, so a stream of arrivals does not hurry the bots along.
  function greet(room, run, now) {
    const state = run.doodle;
    if (!state || now - (state.greetedAt || -Infinity) < doodleMode(room).gapMs[0] / pace) {
      return;
    }
    let soonest = null;
    for (const [charId, next] of state.next) {
      if (typeof next === 'number' && (soonest === null || next < state.next.get(soonest))) {
        soonest = charId;
      }
    }
    // Only when no bot was about to draw anyway.
    const mode = doodleMode(room);
    if (soonest !== null && state.next.get(soonest) > now + mode.firstMs[1] / pace) {
      state.next.set(soonest, now + between(rnd, mode.firstMs) / pace);
      state.greetedAt = now;
    }
  }

  // ---- Sending bots home ------------------------------------------------------------------------------

  // A Messy Bots round stops (server/messyBots.js plugs in as parts.round).
  function stopRound(room, reason) {
    if (parts.round && typeof parts.round.stop === 'function' && roundActive(room)) {
      parts.round.stop(room, reason);
    }
  }

  function setDoodlePref(room, on) {
    const prefs = normalizeBotPrefs(room.botPrefs);
    if (prefs.doodle === on) {
      return false;
    }
    room.botPrefs = { ...prefs, doodle: on };
    deps.persistRoom(room.code);
    return true;
  }

  /**
   * Bots leave now and stay away from this room for `ms` (ten minutes): a
   * moderation event happened here (a corroborated flag, a moderator hid or
   * removed a bot's stroke). A running round stops.
   */
  function rest(room, reason = 'rest', ms = REST_MS) {
    if (!room) {
      return;
    }
    guarded(room, () => {
      const now = clock();
      const span = finiteNumber(ms) && ms > 0 ? ms : REST_MS;
      quiet.set(room, Math.max(quiet.get(room) || 0, now + span));
      stopRound(room, 'changed');
      const present = Boolean(room.botRun) || Boolean(room.bots && room.bots.size > 0);
      if (present) {
        quit(room, typeof reason === 'string' && reason ? reason.slice(0, 40) : 'rest');
      }
      if (doodleWanted(room) && room.users && room.users.size > 0) {
        waiting.add(room); // the bots come back when the quiet period is over
        if (!present) {
          announce(room);
        }
      }
    });
  }

  /**
   * Every bot leaves now: a host's "Send the bots home", or a moderator
   * removing a bot. In a private room the doodle toggle goes off (and is
   * saved); a public room is left alone for half an hour. A running round
   * stops. Returns true. (server.js also hands over who asked; nothing here
   * uses a person's name: bots never write text.)
   */
  function sendHome(room) {
    if (!room) {
      return false;
    }
    return guarded(room, () => {
      const now = clock();
      stopRound(room, 'host');
      if (room.audience === 'friends') {
        setDoodlePref(room, false);
      } else {
        quiet.set(room, Math.max(quiet.get(room) || 0, now + HOME_QUIET_MS));
      }
      if (room.botRun || (room.bots && room.bots.size > 0)) {
        quit(room, 'home');
      } else {
        announce(room);
      }
      if (doodleWanted(room) && room.users && room.users.size > 0) {
        waiting.add(room);
      } else {
        waiting.delete(room);
      }
      return true;
    }) === true;
  }

  /** A moderator hid or removed these ops. If any of them is a bot's, the bots rest. */
  function noteModerated(room, opIds) {
    if (!room || botOpsIn(room) === 0) {
      return;
    }
    const ids = cleanOpIds(opIds);
    if (ids.size > 0 && splitBotOps(room, ids).bots.length > 0) {
      rest(room, 'moderated');
    }
  }

  // ---- The ticker -------------------------------------------------------------------------------

  function flushDone() {
    if (pendingDone.length === 0) {
      return;
    }
    for (const { fn, result } of pendingDone.splice(0)) {
      try {
        fn(result);
      } catch (error) {
        log(`[room-bots] a painting callback threw: ${error && error.message ? error.message : error}`);
      }
    }
  }

  // Load shedding: how late the ticker itself runs, as a moving average.
  // Strained after LATE_HIGH_FOR_MS above LATE_HIGH_MS; calm again after
  // LATE_LOW_FOR_MS under LATE_LOW_MS.
  function noteLateness(now) {
    if (lastTickAt !== null) {
      lateness = lateness * 0.8 + Math.max(0, now - lastTickAt - tickMs) * 0.2;
      if (lateness > LATE_HIGH_MS) {
        if (lateSince === null) {
          lateSince = now;
        }
        if (now - lateSince >= LATE_HIGH_FOR_MS) {
          strained = true;
        }
      } else {
        lateSince = null;
      }
      if (strained && lateness < LATE_LOW_MS) {
        if (calmSince === null) {
          calmSince = now;
        }
        if (now - calmSince >= LATE_LOW_FOR_MS) {
          strained = false;
          calmSince = null;
        }
      } else {
        calmSince = null;
      }
    }
    lastTickAt = now;
  }

  // Has the engine nothing left to do in this room? (Doodle bots that belong
  // here are in room.bots, so a room they doodle in is never idle.)
  function idle(room, run, now) {
    return run.jobs.length === 0 && room.bots.size === 0 && now >= run.keepUntil;
  }

  function stepRoom(room, now, budget) {
    const run = room.botRun;
    if (!run) {
      active.delete(room);
      return;
    }
    // 1. Bots never outstay the people, or a room that is gone.
    if (room.users.size === 0 || deps.rooms.get(room.code) !== room) {
      stopRound(room, 'empty');
      quit(room, 'empty');
      return;
    }
    // 2. A room that changed kind (locked, a sheet, a new layer, ...) loses its
    //    bots at once, and a round there stops.
    if (botBlockReason(room, blockDeps)) {
      stopRound(room, 'changed');
      if (run.jobs.length > 0 || room.bots.size > 0) {
        sendBotsAway(room, 'room_kind');
      } else {
        announce(room);
      }
      if (idle(room, run, now)) {
        retire(room);
      }
      return;
    }
    // 3. The grid: start again when the history was replaced, and build a little more.
    syncGrid(room, run);
    if (!run.builder.done && budget.left > 0) {
      const startedAt = buildClock();
      advanceBuilder(run.builder, run.grid, room.history, budget.left, buildClock);
      budget.left -= buildClock() - startedAt;
    }
    // 4. Running strokes.
    for (const job of [...run.jobs]) {
      if (!job.ended) {
        advanceJob(room, run, job, now);
      }
    }
    // 5. A Messy Bots round, when one is on (server/messyBots.js).
    if (room.messy && parts.round) {
      parts.round.step(room, run, now);
    }
    // 6. Doodle mode: who is here, and whose turn it is to draw.
    doodleStep(room, run, now);
    penStep(room, run, now);
    // 7. Tell the room what changed; forget a room with nothing left to do.
    announce(room);
    if (idle(room, run, now)) {
      retire(room);
    }
  }

  /** One engine step. `now` is what deps.now returns; tests call this themselves. */
  function tick(now = clock()) {
    noteLateness(now);
    flushDone();
    if (stopped || shuttingDown()) {
      return;
    }
    if (parts.round) {
      parts.round.poll(now); // a round's result card comes down when its time is up
    }
    if (paused()) {
      // The admin pause: every bot leaves, in every room, at once.
      for (const room of [...active]) {
        try {
          stopRound(room, 'paused');
          quit(room, 'paused');
        } catch (error) {
          failRoom(room, error);
        }
      }
      return;
    }
    pollWaiting(now);
    if (active.size === 0) {
      return;
    }
    ticks += 1;
    plansLeft = MAX_PLANS_PER_TICK;
    // One grid-building budget for all rooms together, starting from a
    // different room each tick so every room gets its share.
    const budget = { left: GRID_BUDGET_MS };
    const order = [...active];
    const first = ticks % order.length;
    for (let i = 0; i < order.length; i += 1) {
      const room = order[(first + i) % order.length];
      try {
        stepRoom(room, now, budget);
      } catch (error) {
        failRoom(room, error);
      }
    }
  }

  // ---- Hooks server.js calls -------------------------------------------------------------------

  // A hook never throws into server.js.
  function guarded(room, work) {
    try {
      return work();
    } catch (error) {
      if (room) {
        failRoom(room, error);
      } else {
        log(`[room-bots] ${error && error.message ? error.message : error}`);
      }
      return undefined;
    }
  }

  /** A person joined: tell them about the bots here. */
  function onJoin(room, user) {
    guarded(null, () => {
      // An owned room is never a solo room: once its maker has signed in on
      // the device that opened it (and so became its owner), the solo key goes
      // and the room is an ordinary owned private room.
      const prefs = room.botPrefs;
      let claimed = false;
      if (prefs && prefs.soloKey && room.ownerProfileId) {
        room.botPrefs = { ...prefs, soloKey: null };
        deps.persistRoom(room.code);
        claimed = true;
      }
      // A person arriving wakes doodle mode where it is switched on, and one of
      // the bots already there draws soon.
      const now = clock();
      const had = room.botRun;
      const woke = wake(room, now);
      if (had) {
        greet(room, had, now);
      }
      // Most rooms never see a bots_state: it is only sent where bots may run
      // or are present.
      const state = stateOf(room);
      if (state.allowed || state.bots.length > 0) {
        send(user.ws, state);
      }
      if (woke || claimed) {
        announce(room, user.id); // everyone else hears that the bots are here, or that the room is no longer solo
      }
      // A round that is on, or its result while that is still up.
      if (room.messy && parts.round) {
        parts.round.onJoin(room, user);
      }
    });
  }

  /** A moderator started watching: the same view of the bots a member gets. */
  function onWatcherJoin(ws, room) {
    guarded(null, () => {
      const state = stateOf(room);
      if (state.allowed || state.bots.length > 0) {
        send(ws, state);
      }
      if (room.messy && parts.round) {
        parts.round.onWatcherJoin(ws, room);
      }
    });
  }

  /** A person left (they are already out of room.users). */
  function onLeave(room, user) {
    if (room.users.size === 0) {
      waiting.delete(room);
    }
    const run = room.botRun;
    if (!run && !(room.bots && room.bots.size > 0)) {
      return;
    }
    guarded(room, () => {
      if (room.users.size === 0) {
        stopRound(room, 'empty');
        quit(room, 'empty'); // bots never keep a room company on their own
        return;
      }
      if (run && user) {
        for (const job of [...run.jobs]) {
          if (job.requestedBy && job.requestedBy === user.id) {
            endJob(room, run, job, 'canceled', 'left');
          }
        }
      }
    });
  }

  /**
   * A person's op, validated and stamped, immediately BEFORE it is stored.
   *
   * 1. Yield first. A bot stroke the op reaches is closed now, so its closing
   *    op is stored and relayed before the person's op. A brush stroke lands
   *    on a client's layer when its end op arrives; closing first is what puts
   *    the person's paint on top of the bot's on every screen.
   * 2. Fold the op into the grid: the cells it touches stop being a bot's.
   * 3. Remember where people are painting right now.
   *
   * 4. In a Messy Bots round: score an eraser op and note it for removal
   *    (server/messyBots.js). This comes last, so the op has its final id.
   *
   * When a bot op was stored first, the person's op is given a fresh op id,
   * so a history always stays in op-id order (the op log, the join cache and
   * moderation all rely on that).
   *
   * Returns false for the one kind of op that must not be stored: the tail of
   * an eraser stroke that belonged to a round which has just ended (the whole
   * stroke went with the round). Anything else returns undefined.
   */
  function onPeopleOp(room, user, op) {
    const run = room.botRun;
    if (!run) {
      // No bots are at work here. Only a round's result can still be up.
      return room.messy && parts.round
        ? guarded(null, () => parts.round.onPeopleOp(room, user, op, clock()))
        : undefined;
    }
    return guarded(room, () => {
      const now = clock();
      syncGrid(room, run);
      if (run.jobs.length > 0) {
        const bounds = opBoundsIn(run.grid, op);
        if (bounds) {
          const seq = room.opSeq;
          for (const job of [...run.jobs]) {
            const box = job.ended ? null : yieldBox(job);
            if (box && touches(bounds, box)) {
              yieldJob(room, run, job, now);
            }
          }
          if (room.opSeq !== seq) {
            op.opId = (room.opSeq = (room.opSeq || 0) + 1);
          }
        }
      }
      markOp(run.grid, op, PAINT);
      const points = op && op.kind === 'draw' && Array.isArray(op.points) ? op.points : null;
      // Where the op was made: a stroke's newest point, a shape's end, a text's
      // point, a fill's tapped point.
      const spot = op && op.kind === 'fill' ? { x: op.x, y: op.y } : op && (op.end || op.point);
      const last = points && points.length > 0 ? points[points.length - 1] : spot || null;
      if (last && finiteNumber(last.x) && finiteNumber(last.y)) {
        run.recent.push({ x: last.x, y: last.y, at: now });
        if (run.recent.length > 64) {
          run.recent.shift();
        }
      }
      return room.messy && parts.round ? parts.round.onPeopleOp(room, user, op, now) : undefined;
    });
  }

  function deny(user, action, reason) {
    send(user.ws, { type: 'bots_denied', action, reason });
  }

  const ACTIONS = new Set(['state', 'doodle_on', 'doodle_off', 'home', 'messy_start', 'messy_stop']);

  /** A `bots` message from a member (spec 4.1). */
  function onMessage(room, user, data) {
    guarded(null, () => {
      const action = data && typeof data.action === 'string' && ACTIONS.has(data.action) ? data.action : null;
      if (!rateOk(`bots:${user.id}`, 12, 60_000)) {
        deny(user, action, 'slow_down');
        return;
      }
      if (!action) {
        return;
      }
      if (action === 'state') {
        // To the sender only, whatever it holds: an idle room pushes no
        // bots_state by itself, so the panel asks when it opens.
        send(user.ws, stateOf(room));
        return;
      }
      const now = clock();
      const priv = room.audience === 'friends';
      const host = isHost(room, user);
      // The room hears about a change; the sender always gets an answer.
      const answer = (changed) => {
        if (changed) {
          announce(room);
        } else {
          send(user.ws, stateOf(room));
        }
      };
      // The two start actions are refused while the engine is off or paused.
      // The three stop actions always work: they can only remove bots.
      if (action === 'doodle_on' || action === 'messy_start') {
        if (off()) {
          deny(user, action, 'off');
          return;
        }
        if (paused()) {
          deny(user, action, 'paused');
          return;
        }
      }
      if (action === 'doodle_on') {
        if (!host) {
          deny(user, action, 'not_host');
          return;
        }
        if (!priv) {
          deny(user, action, 'not_private');
          return;
        }
        const block = botBlockReason(room, blockDeps);
        if (block) {
          deny(user, action, block);
          return;
        }
        const changed = setDoodlePref(room, true);
        const woke = wake(room, now);
        answer(changed || woke);
        return;
      }
      if (action === 'doodle_off') {
        if (!host) {
          deny(user, action, 'not_host');
          return;
        }
        if (!priv) {
          deny(user, action, 'not_private');
          return;
        }
        const changed = setDoodlePref(room, false);
        const present = Boolean(room.bots) && [...room.bots.values()].some((bot) => bot.role === 'doodle');
        waiting.delete(room);
        if (present) {
          // The doodle bots close their stroke and leave; the room is told.
          sendBotsAway(room, 'doodle_off', { only: (bot) => bot.role === 'doodle' });
        } else {
          answer(changed);
        }
        return;
      }
      if (action === 'home') {
        if (host) {
          sendHome(room); // every bot, in any room; a running round stops
          return;
        }
        if (!priv) {
          deny(user, action, 'not_host');
          return;
        }
        // Any member of a private room may send the doodle and painter bots
        // home: stopping a bot is never a privileged act there. A running
        // round is left alone (it ends by itself).
        const changed = setDoodlePref(room, false);
        const leaving = (bot) => bot.role === 'doodle' || bot.role === 'painter';
        const present = Boolean(room.bots) && [...room.bots.values()].some(leaving);
        waiting.delete(room);
        if (present) {
          sendBotsAway(room, 'home', { only: leaving });
        } else {
          answer(changed);
        }
        return;
      }
      // messy_start and messy_stop belong to the round (server/messyBots.js).
      if (parts.round && typeof parts.round.onAction === 'function') {
        parts.round.onAction(room, user, action, { host, deny: (reason) => deny(user, action, reason) });
      } else if (action === 'messy_start') {
        deny(user, action, 'off'); // no game on this server (bots_state says playWhy: 'off')
      }
    });
  }

  /**
   * A public room reached its history cap: every bot op leaves the history,
   * in one pass, before any person's op is trimmed. That is what makes "a
   * bot's op never pushes a person's art out of a public room" exact. The
   * bots leave first; nothing is re-sent (people who are there keep the
   * pixels, as they do for the ordinary trim). Private rooms are not touched:
   * there a bot's op is trimmed in its turn like anyone's.
   *
   * server.js calls this from inside appendRoomOp, which may be this engine's
   * own commit: nothing here stores an op, and a second call for the same
   * room while the first is running returns at once.
   */
  function shedForCap(room) {
    if (!room || room.audience !== 'kid_safe' || shedding.has(room) || botOpsIn(room) === 0) {
      return;
    }
    shedding.add(room);
    try {
      if (room.botRun || (room.bots && room.bots.size > 0)) {
        // An open stroke is closed for the clients, not stored: its ops are going.
        sendBotsAway(room, 'cap', { store: 'relay' });
      }
      let hiddenChanged = false;
      room.history = room.history.filter((op) => {
        if (!op || !isBotId(op.userId)) {
          return true;
        }
        if (room.hiddenOpIds && room.hiddenOpIds.delete(op.opId)) {
          hiddenChanged = true;
        }
        return false;
      }); // one reassign: historyGen moves on, the base is rewritten once
      if (hiddenChanged) {
        room.hiddenGen = (room.hiddenGen || 0) + 1;
      }
      if (typeof deps.recountFrameOps === 'function') {
        deps.recountFrameOps(room);
      }
      if (typeof deps.invalidateRoomSnapshot === 'function') {
        deps.invalidateRoomSnapshot(room);
      }
    } catch (error) {
      log(`[room-bots] shedForCap: ${error && error.message ? error.message : error}`);
    } finally {
      shedding.delete(room);
    }
  }

  /** The room is being closed and deleted: forget it. Nothing is stored or sent. */
  function dropRoom(room) {
    waiting.delete(room);
    if (parts.round) {
      parts.round.drop(room);
    }
    if (!room.botRun && !(room.bots && room.bots.size > 0)) {
      return;
    }
    guarded(room, () => quit(room, 'room_closed', { store: false, tell: false }));
  }

  /**
   * Shutdown: stop the ticker, take every running round's ops out of its
   * room's history (nothing is sent: the sockets are closing), close every
   * open stroke, empty every roster. Safe to call twice.
   */
  function stopAll() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (parts.round) {
      try {
        parts.round.stopAll();
      } catch (error) {
        log(`[room-bots] stopAll: ${error && error.message ? error.message : error}`);
      }
    }
    for (const room of [...active]) {
      try {
        quit(room, 'shutdown', { tell: false });
      } catch (error) {
        failRoom(room, error);
      }
    }
    waiting.clear();
    stopped = true;
    flushDone(); // no later tick will come
  }

  // ---- The painting API (spec 4.4) ---------------------------------------------------------------

  /**
   * The best empty rectangle for a drawing. Sizes in world px.
   * want: { minW, minH, maxW?, maxH?, near?: { x, y } }
   * Answers { ok: true, area: { x, y, w, h } } or { ok: false, reason }:
   *   not_ready   the grid is still being built (this call starts the build;
   *               ask again after 2 s), or the bots are off or paused
   *   no_space    no empty rectangle of the smallest size
   *   room_kind   bots do not run in this kind of room
   */
  function findFreeArea(room, want) {
    try {
      if (!room || botBlockReason(room, blockDeps)) {
        return refuse('room_kind');
      }
      if (off() || paused()) {
        return refuse('not_ready');
      }
      const minW = want && finiteNumber(want.minW) ? clamp(want.minW, CELL, PAGE_W) : NaN;
      const minH = want && finiteNumber(want.minH) ? clamp(want.minH, CELL, PAGE_H) : NaN;
      if (!(minW > 0) || !(minH > 0)) {
        return refuse('no_space');
      }
      const maxW = finiteNumber(want.maxW) ? clamp(want.maxW, minW, PAGE_W) : minW;
      const maxH = finiteNumber(want.maxH) ? clamp(want.maxH, minH, PAGE_H) : minH;
      const now = clock();
      const run = activate(room, now);
      if (!run) {
        return refuse('not_ready');
      }
      syncGrid(room, run);
      run.keepUntil = Math.max(run.keepUntil, now + KEEP_GRID_MS);
      if (!run.builder.done) {
        return refuse('not_ready');
      }
      const near = want.near && finiteNumber(want.near.x) && finiteNumber(want.near.y)
        ? want.near
        : { x: PAGE_W / 2, y: PAGE_H / 2 };
      // The largest size that fits, nearest to `near` (or to the middle of the page).
      for (const share of [1, 0.75, 0.5, 0.25, 0]) {
        const w = Math.round(minW + (maxW - minW) * share);
        const h = Math.round(minH + (maxH - minH) * share);
        const cw = Math.ceil(w / CELL);
        const ch = Math.ceil(h / CELL);
        const gridW = PAGE_W / CELL;
        let best = null;
        let bestDistance = Infinity;
        for (const index of freeWindows(run.grid, cw, ch)) {
          const x = (index % gridW) * CELL + Math.floor((cw * CELL - w) / 2);
          const y = Math.floor(index / gridW) * CELL + Math.floor((ch * CELL - h) / 2);
          const distance = Math.hypot(x + w / 2 - near.x, y + h / 2 - near.y);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = { x, y, w, h };
          }
        }
        if (best) {
          return { ok: true, area: best };
        }
        if (maxW === minW && maxH === minH) {
          break;
        }
      }
      return refuse('no_space');
    } catch (error) {
      log(`[room-bots] findFreeArea: ${error && error.message ? error.message : error}`);
      return refuse('not_ready');
    }
  }

  /**
   * Queue strokes for one paint bot to draw at a human pace. Never throws.
   *
   * The engine paints only on cells that were empty when the job started
   * (strokes of ONE job may cross each other; nothing that was on the page
   * before the job is ever painted over), and it closes its open stroke before
   * any person's op that reaches the stroke being drawn is stored, then
   * carries on from the next point as a new stroke. It does not judge what
   * the strokes depict: that is the caller's job.
   *
   * job: {
   *   botId        'pip' | 'fern' | 'momo' | 'zed'
   *   name?        the visible label: one of the CALLER'S OWN fixed strings,
   *                never text a person typed and never model output. Letters
   *                and spaces, at most 23 characters; " the bot" is appended
   *                unless it already ends with the word "bot"
   *   strokes      1..120 of { brush: 'marker'|'crayon'|'paint'|'pencil',
   *                color: '#rrggbb', size: 2..80, closed?, taper?, and exactly
   *                one of nodes: [{ x, y, ox?, oy? }] (2..40 pen-path nodes
   *                inside the area, handles up to 600) or points:
   *                [{ x, y, pressure? }] (2..2000 ready points) }
   *   area         { x, y, w, h } in world px, inside the page, at least
   *                100 x 100; points outside it are dropped
   *   speed?       world px per ms, clamped 0.6..2.4, default 1.3
   *   requestedBy? session id of the person who asked; the job is canceled if
   *                they leave
   *   onDone?      ({ jobId, status: 'done'|'canceled', painted, skipped,
   *                reason? }) => void. `painted` and `skipped` count points.
   *                Called exactly once for an accepted job, whatever ends it,
   *                from a later tick, never from inside this call
   * }
   * Answers { ok: true, jobId, etaMs } or { ok: false, reason }, reason one of
   * off, paused, bad_bot, bad_name, bad_area, bad_strokes, too_large,
   * warm_fill, no_people, not_private, room_kind, busy, budget, server_busy,
   * not_ready (the grid is still being built: ask again after 2 s).
   */
  function enqueueBotPainting(room, job) {
    try {
      if (off()) {
        return refuse('off');
      }
      if (paused()) {
        return refuse('paused');
      }
      const checked = checkPainting(job);
      if (!checked.ok) {
        return checked;
      }
      const { plan } = checked;
      if (!room || !(room.users instanceof Map)) {
        return refuse('room_kind');
      }
      if (room.users.size === 0 || (plan.requestedBy && !room.users.has(plan.requestedBy))) {
        return refuse('no_people');
      }
      if (room.audience !== 'friends') {
        return refuse('not_private');
      }
      if (botBlockReason(room, blockDeps)) {
        return refuse('room_kind');
      }
      if (clock() < (quiet.get(room) || 0)) {
        return refuse('paused'); // bots are staying away from this room after a moderation event
      }
      if (roundActive(room) || (room.botRun && room.botRun.jobs.some((other) => other.kind === 'painter'))) {
        return refuse('busy');
      }
      if (room.history.length + plan.ops > deps.historyCapFor(room) - PAINTER.capMargin
        || botOpsIn(room) >= PAINTER.botOpsCeiling) {
        return refuse('budget');
      }
      if (strained) {
        return refuse('server_busy');
      }
      const now = clock();
      const run = activate(room, now);
      if (!run) {
        return refuse('server_busy');
      }
      syncGrid(room, run);
      if (!run.builder.done) {
        run.keepUntil = Math.max(run.keepUntil, now + KEEP_GRID_MS);
        return refuse('not_ready');
      }
      if (run.grid.blind) {
        return refuse('room_kind'); // an op the grid cannot read: nothing here can be called empty
      }
      const id = botUserId(plan.charId);
      const present = room.bots.get(id);
      const restore = present ? { role: present.role, name: present.name } : null;
      const bot = addBot(room, plan.charId, { role: 'painter', name: plan.name });
      const started = startJob(room, run, {
        kind: 'painter',
        bot,
        box: plan.area,
        clip: plan.area,
        strokes: plan.strokes,
        speed: plan.speed,
        delayMs: between(rnd, PAINTER_DELAY_MS) / pace,
        requestedBy: plan.requestedBy,
        onDone: plan.onDone,
        restore,
      }, now);
      if (!started) {
        if (restore) {
          bot.role = restore.role;
          bot.name = restore.name;
        } else {
          room.bots.delete(id);
        }
        return refuse('server_busy');
      }
      announce(room);
      const pauses = plan.strokes.length * ((PEN_UP_MS[0] + PEN_UP_MS[1]) / 2);
      return { ok: true, jobId: started.id, etaMs: Math.round((plan.length / plan.speed * 1.4 + pauses + PAINTER_DELAY_MS[1]) / pace) };
    } catch (error) {
      log(`[room-bots] enqueueBotPainting: ${error && error.message ? error.message : error}`);
      return refuse('server_busy');
    }
  }

  /** Cancel a queued or running painting job. Its open stroke is closed with end: true. */
  function cancelBotPainting(room, jobId, reason) {
    const run = room && room.botRun;
    if (!run) {
      return false;
    }
    const job = run.jobs.find((other) => other.id === jobId && other.kind === 'painter');
    if (!job) {
      return false;
    }
    return guarded(room, () => {
      endJob(room, run, job, 'canceled', typeof reason === 'string' && reason ? reason.slice(0, 40) : 'canceled');
      return true;
    }) === true;
  }

  /** What the admin console shows (spec 4.3): the engine's own state, no people's data. */
  function adminStatus() {
    const now = clock();
    const rows = [];
    let activeBots = 0;
    let opsLastMinute = 0;
    for (const room of active) {
      const run = room.botRun;
      for (const at of run.rate) {
        if (now - at < 60_000) {
          opsLastMinute += 1;
        }
      }
      if (room.bots.size === 0) {
        continue;
      }
      activeBots += room.bots.size;
      const names = [];
      let mode = 'doodle';
      for (const bot of room.bots.values()) {
        names.push(bot.name);
        if (bot.role === 'painter' && mode === 'doodle') mode = 'painter';
        if (bot.role === 'messy' || bot.role === 'helper') mode = 'messy';
      }
      rows.push({ code: room.code, audience: room.audience, people: room.users.size, bots: names, mode });
    }
    return {
      enabled: enabled && !stopped,
      strained,
      activeRooms: active.size,
      activeBots,
      opsLastMinute,
      rooms: rows.slice(0, MAX_ACTIVE_ROOMS),
    };
  }

  /**
   * An admin switch changed (server/siteSettings.js calls this after the new
   * value is saved). Pause: every bot leaves and every round stops, at once.
   * Public switch off: the public rooms' bots leave. Public switch on, or the
   * pause lifted: doodle mode wakes wherever it is wanted and people are present.
   */
  function onSettings() {
    guarded(null, () => {
      if (off()) {
        return;
      }
      const now = clock();
      if (paused()) {
        for (const room of [...active]) {
          try {
            stopRound(room, 'paused');
            quit(room, 'paused');
          } catch (error) {
            failRoom(room, error);
          }
        }
        return;
      }
      const publicOn = siteSettings().publicRoomBots === true;
      for (const room of deps.rooms.values()) {
        if (!room || !(room.users instanceof Map) || room.users.size === 0) {
          continue;
        }
        try {
          const featured = room.audience === 'kid_safe' && deps.isFeatured(room.code) === true;
          if (room.audience !== 'friends' && !publicOn) {
            waiting.delete(room);
            if (room.botRun || (room.bots && room.bots.size > 0)) {
              quit(room, 'public_off');
            } else if (featured) {
              announce(room); // the room learns that bots no longer come here
            }
            continue;
          }
          if (doodleWanted(room)) {
            const woke = wake(room, now);
            if (woke || featured) {
              announce(room);
            }
          }
        } catch (error) {
          failRoom(room, error);
        }
      }
    });
  }

  /**
   * POST /api/bots/messy-room (spec 4.3): a fresh private room that shows the
   * Messy Bots start card. Sign-in plays no part: no token is read and nothing
   * is awaited.
   *
   * Where accounts are configured a guest cannot enter a private room, so the
   * room remembers a salted hash of the caller's device key and its door
   * (soloGuestDoor, in server.js' join path) opens for that device alone.
   * Without accounts it is an ordinary private room friends can join by code.
   *
   * The room is made in memory only, with no owner and no file: one nobody
   * joins is a phantom room and server.js sweeps it away after five minutes.
   * The first join saves it.
   */
  function registerRoomRoute(app, routeDeps) {
    const { getRoom, genRoomCode, sanitizeKey, blockFor, clientIp } = routeDeps;
    if ([getRoom, genRoomCode, sanitizeKey, blockFor, clientIp].some((dep) => typeof dep !== 'function')) {
      return; // the admin routes alone (a test, or a caller that has no rooms)
    }
    const accounts = routeDeps.accountsConfigured === true;
    const limited = typeof routeDeps.rateOk === 'function' ? routeDeps.rateOk : rateOk;
    app.post('/api/bots/messy-room', (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (off() || paused()) {
        res.status(503).json({ error: 'bots_off' });
        return;
      }
      const offered = isPlainObject(req.body) ? req.body.userKey : null;
      const deviceKey = typeof offered === 'string' && offered ? sanitizeKey(offered) : '';
      if (accounts && (deviceKey.length < 8 || deviceKey.startsWith('pb_'))) {
        res.status(400).json({ error: 'device_key_required' });
        return;
      }
      // The keys the socket door looks a guest up by. An account block is
      // enforced at that door, as it is for every room.
      const address = String(clientIp(req) || '');
      const blocked = blockFor([
        deviceKey ? `dev:${deviceKey}` : null,
        `ip:${address.replace(/[^a-zA-Z0-9:._-]/g, '')}`,
      ]);
      if (blocked) {
        res.status(403).json({ error: 'blocked' });
        return;
      }
      // Two levels, like the Wall: a classroom behind one address is thirty
      // children with thirty device keys.
      if ((deviceKey && !limited(`botroom:dev:${deviceKey}`, 6, 600_000))
        || !limited(`botroom:ip:${address}`, 30, 600_000)) {
        res.status(429).json({ error: 'rate_limited' });
        return;
      }
      let code;
      let solo;
      try {
        code = genRoomCode();
        const room = getRoom(code);
        room.audience = 'friends';
        room.listed = false;
        room.title = 'Messy Bots';
        solo = accounts ? soloKeyFor(code, deviceKey) : null;
        room.botPrefs = { doodle: false, gameRoom: true, soloKey: solo };
        // No save and no owner: see above.
      } catch (error) {
        log(`[room-bots] messy-room: ${error && error.message ? error.message : error}`);
        res.status(500).json({ error: 'server_error' });
        return;
      }
      res.json({ code, solo: Boolean(solo) });
    });
  }

  /**
   * The engine's HTTP routes (spec 4.3). The two admin routes read and flip
   * the site-wide switches and report what the engine is doing:
   *   GET /api/admin/bots   { settings, engine }
   *   PUT /api/admin/bots   { publicRoomBots?: boolean, botsPaused?: boolean }
   * The room route opens a fresh private room for one game ("Play Messy Bots"):
   *   POST /api/bots/messy-room   { userKey }  ->  { code, solo }
   * routeDeps: { adminGuard, siteSettings } for the admin routes, plus
   * { rateOk, clientIp, sanitizeKey, blockFor, genRoomCode, getRoom,
   * accountsConfigured } for the room route (left out: no room route).
   */
  function registerRoutes(app, routeDeps) {
    const { adminGuard, siteSettings: store } = routeDeps;
    registerRoomRoute(app, routeDeps);
    const report = () => {
      const current = store.get();
      return {
        settings: { publicRoomBots: current.publicRoomBots === true, botsPaused: current.botsPaused === true },
        engine: adminStatus(),
      };
    };
    app.get('/api/admin/bots', (req, res) => {
      if (!adminGuard(req, res)) {
        return;
      }
      res.json(report());
    });
    app.put('/api/admin/bots', (req, res) => {
      if (!adminGuard(req, res)) {
        return;
      }
      const body = req.body;
      const keys = isPlainObject(body) ? Object.keys(body) : [];
      const known = keys.every((key) => key === 'publicRoomBots' || key === 'botsPaused');
      if (keys.length === 0 || !known || keys.some((key) => typeof body[key] !== 'boolean')) {
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      try {
        store.set(body); // saved first; the engine hears through the store's onChange
      } catch {
        res.status(503).json({ error: 'persistence_failed' });
        return;
      }
      res.json(report());
    });
    // A body that is not JSON never reaches the handler above.
    app.use('/api/admin/bots', (error, _req, res, next) => {
      if (res.headersSent) {
        next(error);
        return;
      }
      if (error && error.status >= 400 && error.status < 500) {
        res.set('Cache-Control', 'no-store');
        res.status(400).json({ error: 'invalid_request' });
        return;
      }
      next(error);
    });
  }

  // The Messy Bots round runs on this engine's job runner and its one ticker.
  parts.round = createMessyBots({
    deps, knobs, pace, clock, rnd, log,
    send, announce, activate, addBot, removeBot, startJob, endJob, sendBotsAway,
    peopleIn, visibleCount, botOpsIn,
    blockReason: (room) => botBlockReason(room, blockDeps),
    quietUntil: (room) => quiet.get(room) || 0,
    strained: () => strained,
    roomsLeft: () => MAX_ACTIVE_ROOMS - active.size,
    slotBlock,
  });

  if (enabled && deps.autoStart !== false) {
    timer = setInterval(() => tick(clock()), tickMs);
    if (timer.unref) {
      timer.unref();
    }
  }

  return {
    // Hooks.
    onJoin,
    onWatcherJoin,
    onLeave,
    onPeopleOp,
    onMessage,
    onSettings,
    shedForCap,
    noteModerated,
    rest,
    sendHome,
    dropRoom,
    stopAll,
    registerRoutes,
    // Cheap tests.
    isBot: isBotId,
    hasBotPaint: (room) => botOpsIn(room) > 0,
    roundActive,
    // The painting API.
    enqueueBotPainting,
    cancelBotPainting,
    findFreeArea,
    // Reporting and the ticker.
    adminStatus,
    tick,
    // The job runner itself, for this module's own modes (doodle mode, the
    // Messy Bots round) and their tests. Other features paint through
    // enqueueBotPainting, which checks everything first.
    internals: {
      activate, addBot, startJob, endJob, sendBotsAway, announce, stateOf, parts, knobs,
      wake, doodlePlan, quietUntil: (room) => quiet.get(room) || 0, waiting, slotBlock,
    },
  };
}
