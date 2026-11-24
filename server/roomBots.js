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
import { performance } from 'node:perf_hooks';
import { BOTS } from '../src/data/bots.js';
import { botLabel, botUserId, isBotId, isGameBotId } from '../src/utils/botIdentity.js';
import { samplePenPath } from '../src/utils/penPath.js';
import {
  CELL, FIRST_SLOT, MESS, PAGE_H, PAGE_W, PAINT,
  advanceBuilder, createGrid, createGridBuilder, discIsMessOrFree, discIsOwn, freeWindows,
  markOp, opBoundsIn, paintRadius, releaseSlot, reserveBox,
} from './botCanvas.js';
import { DOODLE_SPACING, SPEEDS, brushSettings, isSkinLikeHex, timeStroke } from './botDoodles.js';

// ---- The numbers the engine runs on (spec section 8.1) ---------------------------

const TICK_MS = 100; // one interval for the whole server
const GRID_BUDGET_MS = 4; // grid building per tick, for all rooms together
const MAX_ACTIVE_ROOMS = 40; // rooms that have bots or a grid at one time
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
  const pendingDone = []; // painting callbacks waiting for the next tick
  const hiddenCounts = new WeakMap(); // room -> how many of its ops are hidden
  const ownRate = new Map(); // the fallback limiter's hits, when no rateOk was given
  // The Messy Bots round (server/messyBots.js) plugs in here in a later step.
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
    return {
      type: 'bots_state',
      allowed: why === null,
      why,
      doodle: priv ? prefs.doodle === true : block === null && site.publicRoomBots === true,
      canPlay: playWhy === null,
      playWhy,
      invite: prefs.gameRoom === true,
      solo: Boolean(prefs.soloKey) && !room.ownerProfileId,
      resting: Boolean(room.botRun && room.botRun.resting),
      bots,
    };
  }

  // Tell the room its bots_state, when it differs from what was last sent.
  function announce(room) {
    const run = room.botRun;
    const message = stateOf(room);
    const text = JSON.stringify(message);
    if (run) {
      if (run.lastState === text) {
        return;
      }
      run.lastState = text;
    }
    deps.broadcast(room.code, message);
  }

  // ---- Rooms the engine is working in ----------------------------------------------------

  function activate(room, now) {
    if (room.botRun) {
      return room.botRun;
    }
    if (active.size >= MAX_ACTIVE_ROOMS) {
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
    return `bot-${Math.floor(now).toString(36)}-${strokeCounter.toString(36)}`;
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
    deps.appendRoomOp(room.code, room, op, job.frameId, null); // null: nobody is excluded
    if (room.botOpsGen === room.historyGen && typeof room.botOps === 'number') {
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
    if (stroke.gen === room.historyGen || opInHistory(room.history, stroke.lastOpId)) {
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

  // Has the engine nothing left to do in this room?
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
      quit(room, 'empty');
      return;
    }
    // 2. A room that changed kind (locked, a sheet, a new layer, ...) loses its bots at once.
    if (botBlockReason(room, blockDeps)) {
      if (run.jobs.length > 0 || room.bots.size > 0) {
        sendBotsAway(room, 'room_kind');
      } else {
        announce(room);
      }
      if (idle(room, run, now)) {
        deactivate(room);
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
    // 5. The Messy Bots round step and 6. the doodle step go here (later steps).
    penStep(room, run, now);
    // 7. Tell the room what changed; forget a room with nothing left to do.
    announce(room);
    if (idle(room, run, now)) {
      deactivate(room);
    }
  }

  /** One engine step. `now` is what deps.now returns; tests call this themselves. */
  function tick(now = clock()) {
    noteLateness(now);
    flushDone();
    if (stopped || active.size === 0 || shuttingDown()) {
      return;
    }
    if (paused()) {
      // The admin pause: every bot leaves, in every room, at once.
      for (const room of [...active]) {
        try {
          quit(room, 'paused');
        } catch (error) {
          failRoom(room, error);
        }
      }
      return;
    }
    ticks += 1;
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
      // An owned room is never a solo room.
      const prefs = room.botPrefs;
      if (prefs && prefs.soloKey && room.ownerProfileId) {
        room.botPrefs = { ...prefs, soloKey: null };
        deps.persistRoom(room.code);
      }
      // Most rooms never see a bots_state: it is only sent where bots may run
      // or are present.
      const state = stateOf(room);
      if (state.allowed || state.bots.length > 0) {
        send(user.ws, state);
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
    });
  }

  /** A person left (they are already out of room.users). */
  function onLeave(room, user) {
    const run = room.botRun;
    if (!run && !(room.bots && room.bots.size > 0)) {
      return;
    }
    guarded(room, () => {
      if (room.users.size === 0) {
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
   * When a bot op was stored first, the person's op is given a fresh op id,
   * so a history always stays in op-id order (the op log, the join cache and
   * moderation all rely on that).
   */
  function onPeopleOp(room, user, op) {
    const run = room.botRun;
    if (!run) {
      return;
    }
    guarded(room, () => {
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
      const last = points && points.length > 0 ? points[points.length - 1] : (op && (op.end || op.point)) || null;
      if (last && finiteNumber(last.x) && finiteNumber(last.y)) {
        run.recent.push({ x: last.x, y: last.y, at: now });
        if (run.recent.length > 64) {
          run.recent.shift();
        }
      }
      // A round scores an eraser op here (a later step).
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
      if (action === 'state') {
        // To the sender only, whatever it holds: an idle room pushes no
        // bots_state by itself, so the panel asks when it opens.
        send(user.ws, stateOf(room));
      }
      // The start and stop actions arrive with doodle mode and the game.
    });
  }

  /**
   * At the history cap, a public room sheds its bot ops before any person's
   * op is trimmed. Bots cannot paint in a public room yet; the shedding
   * arrives with the public switch.
   */
  function shedForCap() {}

  /** The room is being closed and deleted: forget it. Nothing is stored or sent. */
  function dropRoom(room) {
    if (!room.botRun && !(room.bots && room.bots.size > 0)) {
      return;
    }
    guarded(room, () => quit(room, 'room_closed', { store: false, tell: false }));
  }

  /** Shutdown: stop the ticker, close every open stroke, empty every roster. Safe to call twice. */
  function stopAll() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    for (const room of [...active]) {
      try {
        quit(room, 'shutdown', { tell: false });
      } catch (error) {
        failRoom(room, error);
      }
    }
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
    shedForCap,
    dropRoom,
    stopAll,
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
    internals: { activate, addBot, startJob, endJob, sendBotsAway, announce, stateOf, parts, knobs },
  };
}
