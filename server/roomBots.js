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

import { createHash, timingSafeEqual } from 'node:crypto';
import { isBotId, isGameBotId } from '../src/utils/botIdentity.js';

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
