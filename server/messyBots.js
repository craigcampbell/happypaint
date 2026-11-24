// Messy Bots: a one-minute clean-up round in a private room.
//
// Two paint bots scribble cool-coloured mess on empty space, the people in
// the room rub it out with the eraser, and a helper bot rubs some out too.
// The promises this module exists to keep:
//   - mess only ever lands on empty space (the engine's grid, server/botCanvas.js);
//   - what is counted is what is on the page: a scribble a player reaches is
//     finished before the player's op is stored, so every spot that is
//     credited is paint the player could really rub out;
//   - nothing rubbed out in a round is lost: when the round ends, every op the
//     round's bots made and every eraser stroke a person began during it are
//     taken out of the room's history in one go, and the room is sent again.
//     The page comes back as it was, plus what people painted meanwhile;
//   - a round never makes a room trim anybody's art: it ends itself 256 ops
//     before the history cap.
//
// The round lives on room.messy and is never saved. It is created inside
// createRoomBots (server/roomBots.js), which hands over its job runner, and
// it is driven by that engine's one ticker.

import { BOTS } from '../src/data/bots.js';
import { isGameBotId } from '../src/utils/botIdentity.js';
import { CELL, FREE, GRID_W, PAGE_H, PAGE_W, createSpots, freeWindows } from './botCanvas.js';
import { MESSES, MESS_BOX, MESS_SPACING, SPEEDS, messBrush, placeStrokes, seeded } from './botDoodles.js';

// ---- The numbers a round runs on (spec sections 5.5 and 8.1) ----------------------

// The countdown, the round and the result card take their lengths from the
// engine's knobs (4 s, 60 s and 20 s unless a test says otherwise).
const AREA_SIZES = [1600, 1400, 1200, 1000]; // the square play area, largest first (world px)
const SWEEP_MS = 3000; // the bots sweep up for at most this long
const COOLDOWN_MS = 5000; // between the end of one round and the start of the next
const GRID_WAIT_MS = 8000; // a countdown waits this much longer for the map of the page
const AREA_RETRY_MS = 500; // how often a countdown that found no area looks again
const SECOND_BOT_MS = 1600; // the second messy bot starts this long after the first
const SCRIBBLE_PAUSE_MS = [1200, 2000]; // a messy bot's rest between two scribbles
const BLOCKED_RETRY_MS = 300; // a bot with nowhere to scribble right now looks again
const MESS_UNTIL = 0.62; // no new scribble after this share of the round
const MIN_AREA_SCRIBBLES = 4; // a play area that is not completely free needs room for this many
const MAX_SCRIBBLES = 10; // scribbles that count ...
const COUNTS_FROM = 1 / 3; // ... one cut short before a third of its length does not
const MAX_STARTS = 24; // scribbles begun in all, counted or not
const MAX_MESS_OPS = 400;
const MAX_BOT_OPS = 600; // every op the round's bots make: mess, helper, sweep
const SCRIBBLE_OPS = 24; // more ops than one scribble or one trace stores
const RING = 2; // empty cells kept around a scribble's box (a size-34 crayon reaches 48 px)
const SNUG_TRIES = 8; // windows looked at for one scribble; the snuggest is taken
const RUB_AWAY_PX = 200; // a new scribble keeps this far from where someone rubbed ...
const RUB_AWAY_MS = 2000; // ... in the last two seconds, when it can
const HELPER_START_MS = 6000;
const HELPER_REST_MS = 2000;
const HELPER_QUIET_MS = 4000; // the helper leaves alone what a person rubbed this lately
const HELPER_SHARE = [0, 0.45, 0.3, 0.18, 0.1]; // of all spots, by people in the room; none from five up
const HELPER_MIN_SPOTS = 10; // the helper waits until it may rub out this many
const SPOT_SPACING = 30; // world px between the points a scribble is counted in
const CAP_MARGIN = 256; // the round ends itself this many ops before the room's history cap
const TICK_MS = 500; // progress messages, at most two a second
const MAX_ROWS = 8; // score rows in a message, the helper's included
const PRE_OPEN_OPS = 300; // how far back a stroke still open when play begins is looked for
const SCORE_MAX_POINTS = 512; // how much of one eraser op is walked for the count
const SCORE_MAX_PX = 8000;
const MAX_RUB_STROKES = 512; // eraser strokes remembered at once

const HELPER = 'bot:helper'; // who the helper's spots are credited to (a person's key never starts with "bot:")
const SWEEP = 'bot:sweep'; // spots rubbed out after time is up: nobody's score

// The helper and the sweep use an eraser a little over twice as wide as the mess.
function eraserSizeFor(messSize) {
  return Math.round(Math.min(82, Math.max(70, 2.4 * messSize)));
}

// How far from an eraser's path a spot counts as rubbed out.
function scoreRadius(size) {
  return 0.45 * size + 4;
}

function clampSize(value) {
  const size = Number(value);
  return Number.isFinite(size) && size > 0 ? Math.min(160, Math.max(1, size)) : 24;
}

function strokeKey(op) {
  return `${op.userId}:${op.strokeId}`;
}

function distanceToBox(point, box) {
  const dx = point.x < box.x ? box.x - point.x : point.x > box.x + box.w ? point.x - box.x - box.w : 0;
  const dy = point.y < box.y ? box.y - point.y : point.y > box.y + box.h ? point.y - box.y - box.h : 0;
  return Math.hypot(dx, dy);
}

// The three characters of a round, in an order that depends only on its id:
// the first two make the mess, the third helps.
function castFor(roundId) {
  let hash = 2166136261;
  for (const char of roundId) {
    hash = Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0;
  }
  const pick = seeded(hash);
  const order = BOTS.map((bot) => bot.id);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(pick() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order.slice(0, 3);
}

// Strokes with no end op yet among the newest ops: they were begun before play.
function openStrokeKeys(history) {
  const open = new Set();
  for (let index = Math.max(0, history.length - PRE_OPEN_OPS); index < history.length; index += 1) {
    const op = history[index];
    if (!op || op.kind !== 'draw') {
      continue;
    }
    if (op.end) {
      open.delete(strokeKey(op));
    } else {
      open.add(strokeKey(op));
    }
  }
  return open;
}

// How snugly a window of ww x wh cells sits: how many of the cells just
// outside it are outside the play area or already taken.
function touching(grid, area, index, ww, wh) {
  const wx = index % GRID_W;
  const wy = Math.floor(index / GRID_W);
  const x0 = Math.ceil(area.x / CELL);
  const y0 = Math.ceil(area.y / CELL);
  const x1 = Math.floor((area.x + area.w) / CELL);
  const y1 = Math.floor((area.y + area.h) / CELL);
  const taken = (cx, cy) => (cx < x0 || cy < y0 || cx >= x1 || cy >= y1 || grid.cells[cy * GRID_W + cx] !== FREE ? 1 : 0);
  let count = 0;
  for (let cx = wx; cx < wx + ww; cx += 1) {
    count += taken(cx, wy - 1) + taken(cx, wy + wh);
  }
  for (let cy = wy; cy < wy + wh; cy += 1) {
    count += taken(wx - 1, cy) + taken(wx + ww, cy);
  }
  return count;
}

/**
 * The play area, or null when the page has no room for a round.
 *
 * First choice: the largest completely free square nearest the middle of the
 * page, so the round stays clear of everything that is on it.
 *
 * A page that people or doodle bots have dotted with small pictures soon has
 * no such square left, although there is plenty of empty space between the
 * pictures. Then the square that can take the most scribbles is used (mess
 * only ever lands on free windows inside the area, whatever else the area
 * holds): free windows of a scribble's smallest box with its ring, none
 * overlapping another, are picked across the page, and a square needs
 * MIN_AREA_SCRIBBLES of them inside it. Among equals: the least paint
 * inside, the larger square, the middle of the page.
 */
export function chooseArea(grid) {
  if (!grid || grid.blind) {
    return null;
  }
  for (const size of AREA_SIZES) {
    const cells = size / CELL;
    let best = -1;
    let bestDistance = Infinity;
    for (const index of freeWindows(grid, cells, cells)) {
      const x = (index % GRID_W) * CELL + size / 2;
      const y = Math.floor(index / GRID_W) * CELL + size / 2;
      const distance = Math.hypot(x - PAGE_W / 2, y - PAGE_H / 2);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = index;
      }
    }
    if (best >= 0) {
      return { x: (best % GRID_W) * CELL, y: Math.floor(best / GRID_W) * CELL, w: size, h: size };
    }
  }
  // No free square. Taken cells as a summed table, so "is this window free"
  // and "how much paint is in this square" are four look-ups each.
  const gridH = Math.floor(grid.cells.length / GRID_W);
  const stride = GRID_W + 1;
  const table = new Int32Array(stride * (gridH + 1));
  for (let cy = 0; cy < gridH; cy += 1) {
    let row = 0;
    for (let cx = 0; cx < GRID_W; cx += 1) {
      row += grid.cells[cy * GRID_W + cx] !== FREE ? 1 : 0;
      table[(cy + 1) * stride + cx + 1] = table[cy * stride + cx + 1] + row;
    }
  }
  const taken = (cx, cy, cw, ch) => table[(cy + ch) * stride + cx + cw] - table[cy * stride + cx + cw]
    - table[(cy + ch) * stride + cx] + table[cy * stride + cx];
  // Free windows of the smallest scribble (its ring included) that do not
  // overlap each other, picked row by row across the whole page. How many of
  // them lie inside a square is how many scribbles that square can surely take.
  const ww = Math.ceil(MESS_BOX.minW / CELL) + RING * 2;
  const wh = Math.ceil(MESS_BOX.minH / CELL) + RING * 2;
  const used = new Uint8Array(GRID_W * gridH);
  const picks = new Int32Array(stride * (gridH + 1)); // summed table of the picked windows' top-left cells
  const picked = new Uint8Array(GRID_W * gridH);
  let any = false;
  for (let cy = 0; cy + wh <= gridH; cy += 1) {
    for (let cx = 0; cx + ww <= GRID_W; cx += 1) {
      // Windows of one size overlap only if a corner of one lies in the other.
      if (used[cy * GRID_W + cx] || used[cy * GRID_W + cx + ww - 1]
        || used[(cy + wh - 1) * GRID_W + cx] || used[(cy + wh - 1) * GRID_W + cx + ww - 1]
        || taken(cx, cy, ww, wh) !== 0) {
        continue;
      }
      for (let y = cy; y < cy + wh; y += 1) {
        used.fill(1, y * GRID_W + cx, y * GRID_W + cx + ww);
      }
      picked[cy * GRID_W + cx] = 1;
      any = true;
      cx += ww - 1;
    }
  }
  if (!any) {
    return null;
  }
  for (let cy = 0; cy < gridH; cy += 1) {
    let row = 0;
    for (let cx = 0; cx < GRID_W; cx += 1) {
      row += picked[cy * GRID_W + cx];
      picks[(cy + 1) * stride + cx + 1] = picks[cy * stride + cx + 1] + row;
    }
  }
  const picksIn = (cx, cy, cw, ch) => picks[(cy + ch) * stride + cx + cw] - picks[cy * stride + cx + cw]
    - picks[(cy + ch) * stride + cx] + picks[cy * stride + cx];
  let chosen = null;
  for (const size of AREA_SIZES) {
    const cells = size / CELL;
    for (let cy = 0; cy + cells <= gridH; cy += 1) {
      for (let cx = 0; cx + cells <= GRID_W; cx += 1) {
        // Windows whose top-left cell is far enough from the square's right
        // and bottom edges to lie inside it whole.
        let fit = picksIn(cx, cy, cells - ww + 1, cells - wh + 1);
        if (fit < MIN_AREA_SCRIBBLES) {
          continue;
        }
        fit = Math.min(fit, MAX_SCRIBBLES);
        const paint = taken(cx, cy, cells, cells);
        const distance = Math.hypot((cx + cells / 2) * CELL - PAGE_W / 2, (cy + cells / 2) * CELL - PAGE_H / 2);
        const better = !chosen
          || fit > chosen.fit
          || (fit === chosen.fit && (paint < chosen.paint
            || (paint === chosen.paint && (size > chosen.size
              || (size === chosen.size && distance < chosen.distance)))));
        if (better) {
          chosen = { fit, paint, size, distance, cx, cy };
        }
      }
    }
  }
  return chosen ? { x: chosen.cx * CELL, y: chosen.cy * CELL, w: chosen.size, h: chosen.size } : null;
}

/**
 * The round, for one engine.
 *
 * `engine` is what createRoomBots hands over: its dependencies (`deps`), its
 * knobs, clock and random source, and the parts of its job runner a round
 * needs (activate, addBot, removeBot, startJob, endJob, sendBotsAway,
 * announce, send, peopleIn, visibleCount, botOpsIn, blockReason, quietUntil,
 * strained, roomsLeft, slotBlock).
 *
 * room.messy = {
 *   roundId, phase ('countdown' | 'playing' | 'sweeping' | 'done'),
 *   phaseEndsAt, totalMs, startedBy, startedAt, endedAt,
 *   gen           room.historyGen the round stands on
 *   area          the play area { x, y, w, h }, or null until the page is mapped
 *   scribbles     [{ box, botId, color, size, path, ranges, closed, rubbedAt }]
 *   spots         botCanvas.createSpots(): the points the mess is counted in
 *   players       person key -> { name, color }
 *   painters      the two messy bots: [{ bot, job, scribble, nextAt }]
 *   helper        { bot, job, nextAt }
 *   eraserOpIds   ops of eraser strokes people began in the round (they go)
 *   preOpen       strokes that were already open when play began (they stay)
 *   rubs          eraser strokes in progress: key -> { size, last, pre }
 *   lateRubs      round eraser strokes whose last ops are still arriving after the end
 *   result        { outcome, reason, cleanedPct, drops, reload } once done
 * }
 */
export function createMessyBots(engine) {
  const { deps, knobs, pace, clock, rnd } = engine;
  const log = typeof engine.log === 'function' ? engine.log : () => {};
  const rounds = new Set(); // rooms that carry room.messy
  const lastEnded = new WeakMap(); // room -> when its last round ended

  const between = ([min, max]) => min + rnd() * (max - min);
  const running = (m) => Boolean(m) && (m.phase === 'countdown' || m.phase === 'playing' || m.phase === 'sweeping');
  const busy = (worker) => Boolean(worker.job) && !worker.job.ended;
  const guard = (label, work) => {
    try {
      return work();
    } catch (error) {
      log(`[messy-bots] ${label}: ${error && error.message ? error.message : error}`);
      return undefined;
    }
  };

  // ---- What the room is told -----------------------------------------------------

  function notePlayer(m, user) {
    const key = deps.wipePersonKey(user);
    if (!m.players.has(key) && m.players.size < 200) {
      m.players.set(key, { name: String(user.name || ''), color: user.color || null });
    }
    return key;
  }

  // Score rows: people first, highest first, then the helper. A row's id is
  // the person's session id right now (so a client can mark "You"), or null
  // when they have left; the count belongs to the person, not the socket.
  function scoresOf(room, m) {
    const counts = m.counts || m.spots.cleanedBy;
    const present = new Map();
    for (const user of room.users.values()) {
      const key = deps.wipePersonKey(user);
      if (!present.has(key)) {
        present.set(key, user);
      }
    }
    const rows = [];
    for (const [key, player] of m.players) {
      const user = present.get(key);
      const count = counts.get(key) || 0;
      if (!user && count === 0) {
        continue; // left without rubbing anything out
      }
      if (user) {
        player.name = String(user.name || '');
        player.color = user.color || null;
      }
      rows.push({ id: user ? user.id : null, name: player.name, color: player.color, count });
    }
    rows.sort((a, b) => b.count - a.count);
    const helper = m.helper.bot;
    return [
      ...rows.slice(0, MAX_ROWS - 1),
      { id: helper.id, name: helper.name, color: helper.color, count: counts.get(HELPER) || 0, bot: true, role: 'helper' },
    ];
  }

  function spotsOf(m) {
    return m.finalSpots ? { ...m.finalSpots } : { total: m.spots.total, left: m.spots.left };
  }

  /**
   * The messy_state message (spec 4.2). msLeft is time left in the phase when
   * the message is built, never a timestamp. `late` is for someone who was
   * not there when the round ended (a joiner, a moderator opening the room):
   * their picture arrives clean, so nothing reloads for them, and the reward
   * is for people who were in the round.
   */
  function stateOf(room, now, late = null) {
    const m = room.messy;
    if (!m) {
      return { type: 'messy_state', messy: null };
    }
    let result = m.result ? { ...m.result } : null;
    if (result && late) {
      result.reload = false;
      if (!late.user || !m.players.has(deps.wipePersonKey(late.user))) {
        result.drops = 0;
      }
    }
    return {
      type: 'messy_state',
      messy: {
        roundId: m.roundId,
        phase: m.phase,
        msLeft: Math.max(0, Math.round(m.phaseEndsAt - now)),
        totalMs: m.totalMs,
        area: m.area ? { ...m.area } : null,
        spots: spotsOf(m),
        scores: scoresOf(room, m),
        startedBy: m.startedBy,
        result,
      },
    };
  }

  function publish(room, now) {
    const m = room.messy;
    if (m) {
      m.dirty = false;
      m.lastTickAt = now;
    }
    deps.broadcast(room.code, stateOf(room, now));
  }

  // Progress between phase changes: at most two a second, only when something changed.
  function progress(room, m, now) {
    if (!m.dirty || now - m.lastTickAt < TICK_MS) {
      return;
    }
    m.dirty = false;
    m.lastTickAt = now;
    deps.broadcast(room.code, {
      type: 'messy_tick',
      roundId: m.roundId,
      msLeft: Math.max(0, Math.round(m.phaseEndsAt - now)),
      spots: spotsOf(m),
      scores: scoresOf(room, m),
    });
  }

  // ---- Starting --------------------------------------------------------------------

  function start(room, user, now) {
    const run = engine.activate(room, now);
    if (!run) {
      return 'server_busy';
    }
    // Doodle bots step aside for the whole round: stroke closed, then gone.
    for (const job of [...run.jobs]) {
      if (job.bot.role === 'doodle') {
        engine.endJob(room, run, job, 'canceled', 'round');
      }
    }
    for (const bot of [...room.bots.values()]) {
      if (bot.role === 'doodle') {
        engine.removeBot(room, bot);
      }
    }
    const roundId = `mb${Math.floor(now).toString(36)}${Math.floor(rnd() * 1679616).toString(36).padStart(4, '0')}`;
    const cast = castFor(roundId);
    const painters = [cast[0], cast[1]].map((charId) => ({
      bot: engine.addBot(room, charId, { role: 'messy', game: true }),
      job: null,
      scribble: null,
      nextAt: Infinity,
    }));
    const m = {
      roundId,
      phase: 'countdown',
      phaseEndsAt: now + knobs.messyCountdownMs,
      totalMs: knobs.messyCountdownMs,
      startedBy: String(user.name || ''),
      startedAt: now,
      endedAt: null,
      gen: room.historyGen,
      area: null,
      areaTriedAt: -Infinity,
      scribbles: [],
      spots: createSpots(),
      players: new Map(),
      painters,
      helper: { bot: engine.addBot(room, cast[2], { role: 'helper', game: true }), job: null, nextAt: Infinity },
      sweepers: null,
      targets: null,
      eraserOpIds: new Set(),
      preOpen: new Set(),
      rubs: new Map(),
      // Tails of the round before, if "Play again" came while they were still arriving.
      lateRubs: room.messy && room.messy.lateRubs && room.messy.lateRubs.size > 0 ? room.messy.lateRubs : null,
      rubbed: [], // where people rubbed lately: { x, y, at }
      started: 0,
      counted: 0,
      messOps: 0, // ops of the scribbles that are finished
      noRoom: false,
      playStartedAt: null,
      botOpsBase: 0,
      counts: null,
      finalSpots: null,
      pending: null,
      result: null,
      dirty: false,
      lastTickAt: now,
    };
    for (const person of room.users.values()) {
      notePlayer(m, person);
    }
    room.messy = m;
    rounds.add(room);
    run.maxOpen = 2; // the two messy bots draw at the same time
    engine.announce(room);
    publish(room, now);
    return null;
  }

  /**
   * messy_start and messy_stop (spec 4.1). The engine has already applied the
   * rate limit and refused a start while it is off or paused.
   */
  function onAction(room, user, action, { host, deny }) {
    const now = clock();
    if (action === 'messy_stop') {
      if (!host) {
        deny('not_host');
      } else if (running(room.messy)) {
        stop(room, 'host');
      } else {
        engine.send(user.ws, stateOf(room, now, { user })); // nothing to stop: the sender still hears back
      }
      return;
    }
    if (action !== 'messy_start') {
      return;
    }
    // A public room first: nobody hosts a featured room, and "play in a
    // private room" is the answer that helps there.
    if (room.audience !== 'friends') {
      deny('not_private');
      return;
    }
    if (!host) {
      deny('not_host');
      return;
    }
    const block = engine.blockReason(room);
    if (block) {
      deny(block);
      return;
    }
    const painting = Boolean(room.botRun) && room.botRun.jobs.some((job) => job.kind === 'painter');
    if (running(room.messy) || room.wipeReq || painting) {
      deny('busy');
      return;
    }
    if (now - (lastEnded.has(room) ? lastEnded.get(room) : -Infinity) < COOLDOWN_MS) {
      deny('cooldown');
      return;
    }
    // The reload at the end of a round is a visible redraw on every screen, so
    // a round only starts on a picture that is small enough, and never where
    // it would have to end at once.
    if (engine.visibleCount(room) > knobs.messyMaxRoomOps || room.history.length >= deps.historyCapFor(room) - CAP_MARGIN) {
      deny('too_big');
      return;
    }
    if (now < engine.quietUntil(room)) {
      deny('paused'); // bots are staying away from this room after a moderation event
      return;
    }
    // Where the page is already mapped (bots have been doodling here), a page
    // with no room for a round says so now, not after a countdown.
    const mapped = room.botRun;
    if (mapped && mapped.builder.done && mapped.gen === room.historyGen && !chooseArea(mapped.grid)) {
      deny('no_room');
      return;
    }
    if (engine.strained() || (!room.botRun && engine.roomsLeft() <= 0)) {
      deny('server_busy');
      return;
    }
    // One visitor's share of the rooms with bots (the engine's slotBlock):
    // 'share' when the people here already have bots in their other rooms.
    const slot = typeof engine.slotBlock === 'function' ? engine.slotBlock(room) : null;
    if (slot) {
      deny(slot === 'share' ? 'too_many' : 'server_busy');
      return;
    }
    const refused = start(room, user, now);
    if (refused) {
      deny(refused);
    }
  }

  // ---- The mess ---------------------------------------------------------------------

  function leftOf(m, scribble) {
    let left = 0;
    for (const range of scribble.ranges) {
      left += m.spots.leftIn(range.from, range.to);
    }
    return left;
  }

  // A mess op was stored: its points are counted in, 30 px apart along the line.
  function noteMessOp(m, scribble, op) {
    const range = m.spots.add(op.points, SPOT_SPACING, scribble.sample);
    if (range.to > range.from) {
      const lastRange = scribble.ranges[scribble.ranges.length - 1];
      if (lastRange && lastRange.to === range.from) {
        lastRange.to = range.to;
      } else {
        scribble.ranges.push(range);
      }
    }
    for (const point of op.points) {
      scribble.path.push({ x: point.x, y: point.y });
    }
    m.dirty = true;
  }

  function messOpsOf(m) {
    let ops = m.messOps;
    for (const painter of m.painters) {
      if (painter.job) {
        ops += painter.job.ops.length;
      }
    }
    return ops;
  }

  function botOpsOf(room, m) {
    return Math.max(0, engine.botOpsIn(room) - m.botOpsBase);
  }

  // No more mess will be added.
  function messOver(room, m, now) {
    const drawing = m.painters.filter(busy).length;
    return m.noRoom
      || now - m.playStartedAt >= MESS_UNTIL * knobs.messyRoundMs
      || m.counted + drawing >= MAX_SCRIBBLES
      || m.started >= MAX_STARTS
      || messOpsOf(m) + SCRIBBLE_OPS > MAX_MESS_OPS
      || botOpsOf(room, m) + SCRIBBLE_OPS > MAX_BOT_OPS;
  }

  // A messy bot's scribble is over (finished, cut short by paint, or shooed away).
  function settle(m, painter, now) {
    const { job, scribble } = painter;
    scribble.closed = true;
    const planned = job.painted + job.skipped;
    if (planned > 0 && job.painted / planned >= COUNTS_FROM) {
      m.counted += 1;
    }
    m.messOps += job.ops.length;
    painter.job = null;
    painter.scribble = null;
    painter.nextAt = now + between(SCRIBBLE_PAUSE_MS) / pace;
  }

  // Start one scribble on a free window inside the play area. false when
  // there is nowhere to put one right now.
  function startScribble(room, run, m, painter, now) {
    const brush = messBrush(rnd);
    const wanted = {
      w: Math.round(between([MESS_BOX.minW, MESS_BOX.maxW])),
      h: Math.round(between([MESS_BOX.minH, MESS_BOX.maxH])),
    };
    const lately = m.rubbed.filter((rub) => now - rub.at < RUB_AWAY_MS / pace);
    for (const size of [wanted, { w: MESS_BOX.minW, h: MESS_BOX.minH }]) {
      const cw = Math.ceil(size.w / CELL);
      const ch = Math.ceil(size.h / CELL);
      // The box and its ring, all of it empty and all of it inside the area.
      let windows = freeWindows(run.grid, cw + RING * 2, ch + RING * 2, m.area);
      if (windows.length === 0) {
        continue;
      }
      const boxAt = (index) => ({
        x: ((index % GRID_W) + RING) * CELL + Math.floor((cw * CELL - size.w) / 2),
        y: (Math.floor(index / GRID_W) + RING) * CELL + Math.floor((ch * CELL - size.h) / 2),
        w: size.w,
        h: size.h,
      });
      if (lately.length > 0) {
        // Not under a player's eraser, when there is anywhere else.
        const away = windows.filter((index) => {
          const box = boxAt(index);
          return lately.every((rub) => distanceToBox(rub, box) >= RUB_AWAY_PX);
        });
        if (away.length > 0) {
          windows = away;
        }
      }
      // Of a handful of windows picked at random, the one that sits most snugly
      // against the edge of the play area or the mess already there: scribbles
      // pack, so ten of them find room, and where each lands is still a surprise.
      let chosen = windows[Math.floor(rnd() * windows.length)];
      let snug = touching(run.grid, m.area, chosen, cw + RING * 2, ch + RING * 2);
      for (let i = 1; i < SNUG_TRIES; i += 1) {
        const index = windows[Math.floor(rnd() * windows.length)];
        const touch = touching(run.grid, m.area, index, cw + RING * 2, ch + RING * 2);
        if (touch > snug) {
          snug = touch;
          chosen = index;
        }
      }
      const box = boxAt(chosen);
      const names = Object.keys(MESSES);
      const placed = placeStrokes(MESSES[names[Math.floor(rnd() * names.length)]](rnd), box, { spacing: MESS_SPACING, rot: 0 });
      if (placed.length === 0) {
        continue;
      }
      const scribble = {
        box, botId: painter.bot.id, color: brush.color, size: brush.size,
        path: [], ranges: [], sample: {}, closed: false, rubbedAt: -Infinity,
      };
      const job = engine.startJob(room, run, {
        kind: 'mess',
        bot: painter.bot,
        box,
        strokes: [{ brush: brush.brush, color: brush.color, size: brush.size, points: placed[0].points }],
        speed: SPEEDS.mess,
        onOp: (op) => noteMessOp(m, scribble, op),
      }, now);
      if (!job) {
        return false;
      }
      m.scribbles.push(scribble);
      m.started += 1;
      painter.job = job;
      painter.scribble = scribble;
      return true;
    }
    return false;
  }

  // ---- Bots that rub out: the helper, and the sweep at the end ---------------------

  /**
   * A bot traces a scribble's own path with an eraser: a curved, eased stroke
   * along the line the mess was drawn in, never a pass back and forth over an
   * area. The trace is planned first, so it rubs out at most `limit` spots;
   * the engine's eraser job only ever passes over mess or empty cells. Returns
   * the job, or null when there is nothing here to trace within the limit.
   */
  function startErasing(room, run, m, bot, scribble, { by, speed, limit }, now) {
    const size = eraserSizeFor(scribble.size);
    const r = scoreRadius(size);
    const plan = m.spots.planAlong(scribble.path, r, limit);
    if (plan.first < 0) {
      return null;
    }
    // From a little before the first point that reaches mess to a little after
    // the last one, so the eraser passes right over both ends. Every point of
    // it is inside the planned part of the path, so the limit still holds.
    const overrun = Math.ceil(r / MESS_SPACING) + 1;
    const from = Math.max(0, plan.first - overrun);
    const to = Math.min(plan.to, plan.last + 1 + overrun);
    if (to - from < 2) {
      return null;
    }
    const points = scribble.path.slice(from, to).map((point) => ({ x: point.x, y: point.y, pressure: 0.6 }));
    let strokeId = null;
    let last = null;
    return engine.startJob(room, run, {
      kind: 'erase',
      bot,
      box: scribble.box,
      strokes: [{ brush: 'eraser', color: '#000000', size, points }],
      speed,
      onOp: (op) => {
        const count = m.spots.eraseAlong(op.points, r, by, op.strokeId === strokeId ? last : null);
        strokeId = op.strokeId;
        if (op.points.length > 0) {
          last = op.points[op.points.length - 1];
        }
        if (count > 0) {
          m.dirty = true;
        }
      },
    }, now);
  }

  // The helper: while it is under its share of all the spots made so far, it
  // rubs out the finished scribble with the most mess left that nobody has
  // been rubbing lately.
  function helperStep(room, run, m, now) {
    const helper = m.helper;
    if (helper.job) {
      if (!helper.job.ended) {
        return;
      }
      helper.job = null;
      helper.nextAt = now + HELPER_REST_MS / pace;
    }
    if (now < helper.nextAt) {
      return;
    }
    const share = HELPER_SHARE[Math.min(engine.peopleIn(room), HELPER_SHARE.length)] || 0;
    const allowed = Math.floor(share * m.spots.total) - (m.spots.cleanedBy.get(HELPER) || 0);
    if (allowed <= 0 || botOpsOf(room, m) + SCRIBBLE_OPS > MAX_BOT_OPS) {
      return;
    }
    const candidates = [];
    for (const scribble of m.scribbles) {
      if (!scribble.closed || now - scribble.rubbedAt < HELPER_QUIET_MS / pace) {
        continue;
      }
      const left = leftOf(m, scribble);
      if (left > 0) {
        candidates.push({ scribble, left });
      }
    }
    candidates.sort((a, b) => b.left - a.left);
    for (const { scribble, left } of candidates) {
      if (allowed < Math.min(HELPER_MIN_SPOTS, left)) {
        break; // not worth a trip yet: its share grows with the mess
      }
      const job = startErasing(room, run, m, helper.bot, scribble, { by: HELPER, speed: SPEEDS.helper, limit: allowed }, now);
      if (job) {
        helper.job = job;
        return;
      }
    }
    helper.nextAt = now + BLOCKED_RETRY_MS / pace;
  }

  // ---- The phases -------------------------------------------------------------------

  function countdownStep(room, run, m, now) {
    if (room.historyGen !== m.gen) {
      // The page was cleared or rebuilt while counting down: map it again.
      m.gen = room.historyGen;
      m.area = null;
      m.areaTriedAt = -Infinity;
    }
    const mapped = run.builder.done;
    const due = now >= m.phaseEndsAt;
    if (!m.area && mapped && (due || now - m.areaTriedAt >= AREA_RETRY_MS)) {
      m.areaTriedAt = now;
      m.area = chooseArea(run.grid);
      if (m.area && !due) {
        publish(room, now); // players' screens fit the play area as soon as it is known
      }
    }
    if (!due) {
      return;
    }
    if (!m.area) {
      if (!mapped && now < m.phaseEndsAt + GRID_WAIT_MS) {
        return; // the map of the page is still being drawn up
      }
      finish(room, { outcome: 'stopped', reason: 'no_room', cleanedPct: 0, drops: 0 });
      return;
    }
    m.phase = 'playing';
    m.playStartedAt = now;
    m.phaseEndsAt = now + knobs.messyRoundMs;
    m.totalMs = knobs.messyRoundMs;
    m.gen = room.historyGen;
    m.preOpen = openStrokeKeys(room.history);
    m.botOpsBase = engine.botOpsIn(room);
    m.painters[0].nextAt = now;
    m.painters[1].nextAt = now + SECOND_BOT_MS / pace;
    m.helper.nextAt = now + HELPER_START_MS / pace;
    publish(room, now);
  }

  function playingStep(room, run, m, now) {
    for (const painter of m.painters) {
      if (painter.job && painter.job.ended) {
        settle(m, painter, now);
      }
    }
    for (const painter of m.painters) {
      if (painter.job || now < painter.nextAt || messOver(room, m, now)) {
        continue;
      }
      if (!startScribble(room, run, m, painter, now)) {
        if (m.painters.some(busy)) {
          painter.nextAt = now + BLOCKED_RETRY_MS / pace; // the other bot's ring frees up when it is done
        } else {
          m.noRoom = true; // the play area has no free window left
        }
      }
    }
    // The hard ceilings, whatever the plan said.
    if (messOpsOf(m) >= MAX_MESS_OPS || botOpsOf(room, m) >= MAX_BOT_OPS) {
      for (const painter of m.painters) {
        if (busy(painter)) {
          engine.endJob(room, run, painter.job, 'done', 'budget');
        }
      }
    }
    if (botOpsOf(room, m) >= MAX_BOT_OPS && busy(m.helper)) {
      engine.endJob(room, run, m.helper.job, 'done', 'budget');
    }
    helperStep(room, run, m, now);
    const clean = m.spots.left === 0 && !m.painters.some(busy) && messOver(room, m, now);
    if (now >= m.phaseEndsAt || clean) {
      endPlay(room, run, m, now);
      return;
    }
    progress(room, m, now);
  }

  // Time is up (or the page is clean and no more mess is coming): the result
  // is taken from the spots at this moment, then the bots sweep up.
  function endPlay(room, run, m, now) {
    for (const painter of m.painters) {
      if (painter.job) {
        if (!painter.job.ended) {
          engine.endJob(room, run, painter.job, 'done', 'time'); // a scribble still being drawn is closed
        }
        settle(m, painter, now);
      }
    }
    if (m.helper.job) {
      if (!m.helper.job.ended) {
        engine.endJob(room, run, m.helper.job, 'done', 'time');
      }
      m.helper.job = null;
    }
    const total = m.spots.total;
    const left = m.spots.left;
    m.counts = new Map(m.spots.cleanedBy);
    m.finalSpots = { total, left };
    if (total === 0) {
      finish(room, { outcome: 'stopped', reason: 'no_room', cleanedPct: 0, drops: 0 });
      return;
    }
    const share = left / total;
    const outcome = share <= 0.1 ? 'win' : share <= 0.35 ? 'close' : 'loss';
    m.pending = {
      outcome,
      reason: null,
      cleanedPct: Math.round(100 * (1 - share)),
      drops: outcome === 'win' ? 3 : outcome === 'close' ? 2 : 1, // play Drops; 0 here switches the reward off
    };
    if (left === 0) {
      finish(room, m.pending);
      return;
    }
    m.phase = 'sweeping';
    m.phaseEndsAt = now + SWEEP_MS / pace;
    m.totalMs = Math.round(SWEEP_MS / pace);
    m.sweepers = [...m.painters.map((painter) => painter.bot), m.helper.bot].map((bot) => ({ bot, job: null }));
    m.targets = m.scribbles
      .map((scribble) => ({ scribble, left: leftOf(m, scribble) }))
      .filter((target) => target.left > 0)
      .sort((a, b) => b.left - a.left)
      .map((target) => target.scribble);
    publish(room, now);
  }

  // All three bots rub out what is left, each tracing one scribble's own path
  // (most mess first). People's eraser strokes are still noted for removal;
  // nothing is scored any more.
  function sweepingStep(room, run, m, now) {
    const spent = botOpsOf(room, m) + SCRIBBLE_OPS > MAX_BOT_OPS;
    for (const sweeper of m.sweepers) {
      if (busy(sweeper)) {
        continue;
      }
      sweeper.job = null;
      while (!spent && m.targets.length > 0 && !sweeper.job) {
        const scribble = m.targets.shift();
        sweeper.job = startErasing(room, run, m, sweeper.bot, scribble, { by: SWEEP, speed: SPEEDS.sweep, limit: Infinity }, now);
      }
    }
    if (now >= m.phaseEndsAt || m.spots.left === 0 || !m.sweepers.some(busy)) {
      finish(room, m.pending);
    }
  }

  /** One step of a room's round, from the engine's tick. */
  function step(room, run, now) {
    const m = room.messy;
    if (!running(m)) {
      return;
    }
    if (m.phase === 'countdown') {
      countdownStep(room, run, m, now);
      return;
    }
    if (room.historyGen !== m.gen) {
      stop(room, 'changed'); // a clear, an undo-clear or a moderator's removal replaced the history
      return;
    }
    if (room.history.length >= deps.historyCapFor(room) - CAP_MARGIN) {
      stop(room, 'full');
      return;
    }
    if (m.phase === 'playing') {
      playingStep(room, run, m, now);
    } else {
      sweepingStep(room, run, m, now);
    }
  }

  // ---- People's ops -------------------------------------------------------------------

  // The last ops of an eraser stroke that belonged to a finished round. The
  // whole stroke was taken out with the round, so its tail is not stored.
  function lateRub(m, op) {
    if (!m.lateRubs || m.lateRubs.size === 0 || !op || op.kind !== 'draw') {
      return undefined;
    }
    const key = strokeKey(op);
    if (!m.lateRubs.has(key)) {
      return undefined;
    }
    const settings = op.settings && typeof op.settings === 'object' ? op.settings : null;
    if (op.end || (settings && settings.brush !== 'eraser')) {
      m.lateRubs.delete(key);
    }
    return settings && settings.brush !== 'eraser' ? undefined : false;
  }

  // How much of an op's path is walked for the count: a hand's batch is a few
  // dozen points; anything far longer is not a hand.
  function countedPoints(points) {
    const out = [];
    let length = 0;
    for (const point of points) {
      if (out.length > 0) {
        length += Math.hypot(point.x - out[out.length - 1].x, point.y - out[out.length - 1].y);
        if (!(length <= SCORE_MAX_PX)) {
          break;
        }
      }
      out.push(point);
      if (out.length >= SCORE_MAX_POINTS) {
        break;
      }
    }
    return out;
  }

  /**
   * A person's op, stamped and about to be stored (the engine has already
   * closed any bot stroke it reaches, and given the op its final id). In a
   * round an eraser op is scored and noted for removal. Returns false for an
   * op that must not be stored: the tail of a finished round's eraser stroke.
   */
  function onPeopleOp(room, user, op, now) {
    const m = room.messy;
    if (!m || !op) {
      return undefined;
    }
    if (lateRub(m, op) === false) {
      return false;
    }
    if (m.phase !== 'playing' && m.phase !== 'sweeping') {
      return undefined;
    }
    if (room.historyGen !== m.gen) {
      stop(room, 'changed');
      return lateRub(m, op);
    }
    // Before the op that would bring the room within reach of a trim.
    if (room.history.length >= deps.historyCapFor(room) - CAP_MARGIN) {
      stop(room, 'full');
      return lateRub(m, op);
    }
    if (op.kind !== 'draw' || !Array.isArray(op.points)) {
      return undefined;
    }
    const key = strokeKey(op);
    const settings = op.settings && typeof op.settings === 'object' ? op.settings : null;
    let rub = m.rubs.get(key);
    if (settings) {
      if (settings.brush !== 'eraser') {
        m.rubs.delete(key);
        return undefined; // what people paint in a round stays
      }
      if (!rub) {
        if (m.rubs.size >= MAX_RUB_STROKES) {
          m.rubs.delete(m.rubs.keys().next().value);
        }
        rub = { size: 24, last: null, pre: m.preOpen.has(key) };
        m.rubs.set(key, rub);
      }
      rub.size = clampSize(settings.size);
    } else if (!rub) {
      return undefined; // an op of the old settings-once protocol whose stroke began before the round
    }
    // An eraser stroke begun in the round goes when the round ends. One that
    // was already open when play began was somebody's real correction: it stays.
    if (!rub.pre) {
      m.eraserOpIds.add(op.opId);
    }
    const points = countedPoints(op.points);
    if (points.length > 0) {
      const r = scoreRadius(rub.size);
      // During play the spots go to the person (not the socket: a reconnect
      // keeps the count). After time is up nothing is scored.
      const by = m.phase === 'playing' ? notePlayer(m, user) : SWEEP;
      if (m.spots.eraseAlong(points, r, by, rub.last) > 0) {
        m.dirty = true;
      }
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
      for (const scribble of m.scribbles) {
        const { box } = scribble;
        if (x0 - r <= box.x + box.w && x1 + r >= box.x && y0 - r <= box.y + box.h && y1 + r >= box.y) {
          scribble.rubbedAt = now;
        }
      }
      const tip = op.points[op.points.length - 1];
      rub.last = { x: tip.x, y: tip.y };
      m.rubbed.push({ x: tip.x, y: tip.y, at: now });
      if (m.rubbed.length > 32) {
        m.rubbed.shift();
      }
    }
    if (op.end) {
      m.rubs.delete(key);
    }
    return undefined;
  }

  // ---- Ending -------------------------------------------------------------------------

  /**
   * The one-off removal. Game ops are found by author, never by a list kept
   * in memory, so a stray one cannot survive a round. Returns true when the
   * history was replaced (one reassign: one base rewrite, one reload).
   */
  function removeRoundOps(room, m) {
    const drop = (op) => Boolean(op) && (isGameBotId(op.userId) || m.eraserOpIds.has(op.opId));
    // An undo-clear must never bring the mess back.
    if (Array.isArray(room.lastCleared) && room.lastCleared.some(drop)) {
      room.lastCleared = room.lastCleared.filter((op) => !drop(op));
    }
    const kept = room.history.filter((op) => !drop(op));
    if (kept.length === room.history.length) {
      return false; // nothing of the round is in the history: no reload
    }
    let hiddenChanged = false;
    if (room.hiddenOpIds && room.hiddenOpIds.size > 0) {
      for (const op of room.history) {
        if (drop(op) && room.hiddenOpIds.delete(op.opId)) {
          hiddenChanged = true;
        }
      }
    }
    room.history = kept; // one reassign: historyGen moves on
    if (hiddenChanged) {
      room.hiddenGen = (room.hiddenGen || 0) + 1;
    }
    deps.recountFrameOps(room);
    deps.invalidateRoomSnapshot(room);
    deps.persistRoom(room.code);
    return true;
  }

  // Everyone gets the room again, the way a joiner does: one shared, sliced
  // build, live ops gated behind it. Scene-paged clients refetch their scene.
  function resend(room) {
    if (room.animationEnabled) {
      deps.broadcast(room.code, { type: 'resync' });
      return;
    }
    const sockets = [];
    for (const user of room.users.values()) {
      sockets.push(user.ws);
    }
    if (room.mods) {
      for (const ws of room.mods) {
        sockets.push(ws);
      }
    }
    for (const ws of sockets) {
      guard('reload', () => {
        const sent = deps.catchup.sendRoomCatchUp(ws, room, 'full');
        if (sent && typeof sent.catch === 'function') {
          sent.catch(() => {});
        }
      });
    }
  }

  /**
   * The round is over, whatever ended it: its bots leave, its ops are taken
   * out of the history, the result is published, and the room is sent again
   * when anything was removed. `silent` is for shutdown: nothing is sent
   * (sockets are closing; clients reconnect to a clean room). Every step is
   * guarded, so the removal happens even if telling someone fails.
   */
  function finish(room, result, { silent = false } = {}) {
    const m = room.messy;
    if (!m || m.phase === 'done') {
      return;
    }
    const now = clock();
    const run = room.botRun;
    // 1. The round's bots stop and leave. A stroke still open is closed for the
    //    clients, not stored: its ops are about to go.
    guard('bots leaving', () => engine.sendBotsAway(room, 'round_over', {
      only: (bot) => isGameBotId(bot.id),
      store: silent ? false : 'relay',
      tell: !silent,
    }));
    if (room.bots) {
      for (const bot of [...room.bots.values()]) {
        if (isGameBotId(bot.id)) {
          room.bots.delete(bot.id); // (only when the step above failed)
        }
      }
    }
    if (run) {
      run.maxOpen = 1;
      run.rate = []; // a round is bounded per round, not by the doodle bots' per-minute rate
    }
    // 2. The removal.
    const removed = guard('removal', () => removeRoundOps(room, m)) === true;
    // 3. The result. Eraser strokes of the round that are still coming in are
    //    remembered, so their last ops are not stored either.
    if (!m.lateRubs) {
      m.lateRubs = new Set();
    }
    for (const [key, rub] of m.rubs) {
      if (!rub.pre) {
        m.lateRubs.add(key);
      }
    }
    m.rubs.clear();
    m.eraserOpIds.clear();
    m.painters.forEach((painter) => { painter.job = null; painter.scribble = null; });
    m.helper.job = null;
    m.sweepers = null;
    m.targets = null;
    if (!m.counts) {
      m.counts = new Map(m.spots.cleanedBy);
      m.finalSpots = { total: m.spots.total, left: m.spots.left };
    }
    m.phase = 'done';
    m.endedAt = now;
    m.phaseEndsAt = now + knobs.messyResultMs;
    m.totalMs = knobs.messyResultMs;
    m.result = {
      outcome: result.outcome,
      reason: result.outcome === 'stopped' ? result.reason || null : null,
      cleanedPct: result.cleanedPct,
      drops: result.outcome === 'stopped' ? 0 : result.drops,
      reload: removed && !silent,
    };
    lastEnded.set(room, now);
    if (silent) {
      return;
    }
    // The result goes out BEFORE the reload: a client stops its stroke and
    // shields its canvas when it hears "done", then takes the new picture.
    guard('result', () => publish(room, now));
    if (removed) {
      guard('reload', () => resend(room));
    }
  }

  /** Stop a running round: outcome `stopped`, with why. */
  function stop(room, reason) {
    const m = room.messy;
    if (!running(m)) {
      return;
    }
    const total = m.spots.total;
    finish(room, {
      outcome: 'stopped',
      reason,
      cleanedPct: total > 0 ? Math.round(100 * (1 - m.spots.left / total)) : 0,
      drops: 0,
    });
  }

  // ---- Hooks the engine calls ---------------------------------------------------------

  /** A person joined while a round (or its result) is up. */
  function onJoin(room, user) {
    const m = room.messy;
    if (!m) {
      return;
    }
    if (m.phase === 'countdown' || m.phase === 'playing') {
      notePlayer(m, user);
    }
    engine.send(user.ws, stateOf(room, clock(), { user }));
  }

  /** A moderator started watching. */
  function onWatcherJoin(ws, room) {
    if (room.messy) {
      engine.send(ws, stateOf(room, clock(), {}));
    }
  }

  /**
   * From every engine tick: a result that has been up long enough goes
   * (`messy: null`), and a round whose room the engine no longer works in is
   * ended rather than left hanging.
   */
  function poll(now) {
    if (rounds.size === 0) {
      return;
    }
    for (const room of [...rounds]) {
      const m = room.messy;
      if (!m || deps.rooms.get(room.code) !== room) {
        rounds.delete(room);
        continue;
      }
      if (running(m)) {
        if (!room.botRun) {
          guard('orphan', () => stop(room, 'paused'));
        }
        continue;
      }
      if (now >= m.phaseEndsAt) {
        room.messy = null;
        rounds.delete(room);
        guard('expiry', () => deps.broadcast(room.code, { type: 'messy_state', messy: null }));
      }
    }
  }

  /** The room is being closed and deleted: forget its round. */
  function drop(room) {
    rounds.delete(room);
    if (room.messy) {
      room.messy = null;
    }
  }

  /** Shutdown: every running round takes its ops out of the history. Nothing is sent. */
  function stopAll() {
    for (const room of [...rounds]) {
      guard('shutdown', () => {
        if (running(room.messy)) {
          finish(room, { outcome: 'stopped', reason: null, cleanedPct: 0, drops: 0 }, { silent: true });
        }
      });
      room.messy = null;
    }
    rounds.clear();
  }

  return { onAction, step, onPeopleOp, onJoin, onWatcherJoin, stop, poll, drop, stopAll, stateOf };
}
