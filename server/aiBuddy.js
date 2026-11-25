// The Jam Pass paint buddy ("Buddy the bot"): eligibility, limits, the
// circuit breaker, the request flow, the shutdown stop, the routes and the
// erasure hook. Spec: specs/buddy.md, section 5.7.
//
// A paying owner, in their own private room, types an idea. The words are
// checked locally, reviewed and planned by a text model through OpenRouter
// (server/aiBuddyProvider.js), the plan is clamped into bounded brush strokes
// (server/aiBuddyPlan.js), and the room-bots engine paints them at a person's
// pace on an empty square of the page under a labelled bot. The cost is
// reserved before any provider call and charged afterwards in a ledger under
// DATA_DIR (server/aiBuddyStore.js).
//
// The engine and every server helper arrive as dependencies: this module
// imports no room-bots file. Construction is harmless: no I/O, no timer, no
// call to any injected function, and no throw on any environment value.
import { AI_BUDDY_CONSENT_VERSION, BUDDY_LABEL, BUDDY_NAME, getBuddyRequest } from '../src/data/aiBuddy.js';
import { BOTS } from '../src/data/bots.js';
import { botUserId } from '../src/utils/botIdentity.js';
import { CANVAS_HEIGHT, CANVAS_WIDTH } from '../src/utils/layers.js';
import { LIMITS, planToStrokes } from './aiBuddyPlan.js';
import {
  DEFAULT_BUDDY_FALLBACK, DEFAULT_BUDDY_MODEL, PLAN_TOKENS, blockedLocally, planDrawing,
} from './aiBuddyProvider.js';
import { createAiBuddyStore } from './aiBuddyStore.js';

const ROOM_ROUTE = '/api/rooms/:code/ai-buddy';
const CONSENT_ROUTE = '/api/me/ai-buddy/consent';
const ADMIN_ROUTE = '/api/admin/ai-buddy';
const ROOM_CODE = /^[A-Z0-9_-]{1,16}$/;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const LOG_CODE = /^[a-z_]{1,40}$/;

// Constants (spec 5.7 and 8.1).
const IP_PER_MINUTE = 240;
const POSTS_PER_MINUTE = 12;
const READS_PER_MINUTE = 90;
const ASKS_PER_MINUTE = 3;
const CONSENT_CHANGES = 6; // per account per ten minutes
const CONSENT_WINDOW_MS = 10 * 60_000;
const REFUSALS_PER_DAY = 5;
const MAX_THINKING = 4;
const GRID_WAIT_MS = 8000;
const GRID_STEP_MS = 500;
const PROVIDER_BUDGET_MS = 40_000;
const HANG_GUARD_MS = 50_000;
const ENQUEUE_WAIT_MS = 10_000;
const ENQUEUE_STEP_MS = 1000;
const WATCHDOG_EXTRA_MS = 60_000;
const WATCHDOG_MAX_MS = 5 * 60_000;
const AREA_MIN = 480;
const AREA_MAX = 900;
// P12's headroom is the engine's own op count for the longest plan Buddy can send. The engine
// (roomBots checkPainting) counts per stroke min(points, ceil(length / (speed * BATCH_MS * 0.5))) + 2,
// at its default speed 1.3 and BATCH_MS 240. A plan has at most LIMITS.strokes strokes and
// LIMITS.lengthSides * side of path in all, so the count is at most 150 + 40 + 80 = 270 at side 900.
const ENGINE_SPEED = 1.3;
const ENGINE_BATCH_MS = 240;
export const HEADROOM_OPS = Math.ceil(LIMITS.lengthSides * AREA_MAX / (ENGINE_SPEED * ENGINE_BATCH_MS * 0.5))
  + 3 * LIMITS.strokes;
const HISTORY_MARGIN = 512; // the engine's own margin under the history cap
const BOT_OPS_CEILING = 2000; // the engine's bot-op ceiling for a private room
const SYSTEM_LINE_GAP_MS = 10 * 60_000;
const DEFAULT_ESTIMATE = 1000; // micro-dollars per drawing before there is any history
const CHARACTERS = ['momo', 'zed', 'fern', 'pip'];
const PAGE_CENTRE = { x: CANVAS_WIDTH / 2, y: CANVAS_HEIGHT / 2 };

// The label comes first: on a phone the end of the chat bubble's last line can sit under other controls.
export const BUDDY_SYSTEM_LINE = 'Buddy the bot is an AI helper, not a person. The host asked it to draw a picture.';

// Circuit breaker durations (spec 5.7).
const MINUTE = 60_000;
const BREAKER = { credits: 30 * MINUTE, budget: 30 * MINUTE, key: 60 * MINUTE, rate: MINUTE, no_cost: 15 * MINUTE };
const PROVIDER_STEPS = [5 * MINUTE, 15 * MINUTE, 60 * MINUTE];
const FAILURES_TO_OPEN = 5;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const marker = (code) => Object.assign(new Error(code), { code });

// Settings: a value is used only when it parses into its allowed range.
function readSettings(env, log) {
  const source = env && typeof env === 'object' ? env : {};
  const raw = (name) => {
    try {
      const value = source[name];
      return typeof value === 'string' ? value.trim() : undefined;
    } catch {
      return undefined;
    }
  };
  const ignored = (name) => log(`[ai-buddy] ignoring ${name}: not a valid value`);
  const number = (name, fallback, min, max, integer = false) => {
    const text = raw(name);
    if (text === undefined || text === '') return fallback;
    const value = Number(text);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      ignored(name);
      return fallback;
    }
    return value;
  };
  const micro = (usd) => Math.round(usd * 1e6);
  const modelId = (name, fallback, allowEmpty) => {
    const text = raw(name);
    if (text === undefined) return fallback;
    if (text === '') return allowEmpty ? '' : fallback;
    if (!MODEL_ID.test(text)) {
      ignored(name);
      return fallback;
    }
    return text;
  };
  const effortText = raw('AI_BUDDY_REASONING_EFFORT');
  let reasoningEffort = 'none';
  if (effortText) {
    if (Object.hasOwn(PLAN_TOKENS, effortText)) reasoningEffort = effortText;
    else ignored('AI_BUDDY_REASONING_EFFORT');
  }
  return {
    capMonthly: micro(number('AI_BUDDY_CAP_MONTHLY_PLAN_USD', 1, 0, 20)),
    capYearly: micro(number('AI_BUDDY_CAP_YEARLY_PLAN_USD', 0.5, 0, 20)),
    reserve: micro(number('AI_BUDDY_MAX_REQUEST_USD', 0.02, 0.001, 1)),
    globalCap: micro(number('AI_BUDDY_GLOBAL_MONTHLY_USD', 25, 0, 10_000)),
    dailyRequests: number('AI_BUDDY_DAILY_REQUESTS', 40, 1, 500, true),
    model: modelId('AI_BUDDY_MODEL', DEFAULT_BUDDY_MODEL, false),
    // An explicitly empty fallback means "no fallback".
    fallbackModel: modelId('AI_BUDDY_FALLBACK_MODEL', DEFAULT_BUDDY_FALLBACK, true),
    reasoningEffort,
    apiKey: raw('OPENROUTER_API_KEY') || '',
    requires: {
      flag: raw('AI_BUDDY_ENABLED') === 'true',
      billing: Boolean(raw('STRIPE_PRODUCT_FAMILY')),
      key: Boolean(raw('OPENROUTER_API_KEY')),
      bots: raw('ROOM_BOTS') !== 'off',
    },
  };
}

function defaultSleep(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

const defaultTimers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clear(handle) { clearTimeout(handle); },
};

export function createAiBuddy({
  dataDir, enabled, env,
  rooms, billing, roomBots, botsPaused, botOpsIn, botBlockReason, isSkinLikeHex,
  accountsConfigured, identity, eligibleOwner, liveMember,
  historyCapFor, broadcast, pushSystemChat, rateOk, clientIp, adminGuard,
  // optional, for tests:
  fetchImpl, now = () => Date.now(), sleep = defaultSleep, timeoutSignal = (ms) => AbortSignal.timeout(ms),
  store, planDrawingImpl = planDrawing, timers = defaultTimers, log = (line) => console.warn(line),
} = {}) {
  const on = enabled === true;
  let settings;
  try {
    settings = readSettings(env, on ? log : () => {});
  } catch {
    settings = readSettings({}, () => {});
  }

  // The ledger is created on first use, never at construction.
  let ledgerStore = store || null;
  const ledger = () => {
    if (!ledgerStore) ledgerStore = createAiBuddyStore(dataDir, { now });
    return ledgerStore;
  };

  // Requests in progress, by profile id: one per account.
  const entries = new Map();
  const systemLines = new Map(); // room code -> when the last system line was sent
  const breaker = { openUntil: 0, reason: null, failures: 0, openings: 0, latched: false };
  let stopped = false;

  // ---- Breaker --------------------------------------------------------------------------

  function breakerOpen() {
    return breaker.latched || breaker.openUntil > now();
  }

  function openBreaker(reason, ms) {
    if (breaker.latched) return;
    breaker.reason = reason;
    breaker.openUntil = now() + ms;
    log(`[ai-buddy] breaker open: ${reason}`);
  }

  function latchCostGuard() {
    if (breaker.latched) return;
    breaker.latched = true;
    breaker.reason = 'cost_guard';
    breaker.openUntil = 0;
    log('[ai-buddy] breaker open: cost_guard');
  }

  function providerFailure(error) {
    const status = error?.httpStatus;
    if (status === 402) return openBreaker('credits', BREAKER.credits);
    if (status === 403 && error.limitSource) return openBreaker('budget', BREAKER.budget);
    if (status === 401) return openBreaker('key', BREAKER.key);
    if (status === 429) return openBreaker('rate', BREAKER.rate);
    breaker.failures += 1;
    if (breaker.failures >= FAILURES_TO_OPEN) {
      breaker.failures = 0;
      breaker.openings += 1;
      openBreaker('provider', PROVIDER_STEPS[Math.min(breaker.openings, PROVIDER_STEPS.length) - 1]);
    }
  }

  function providerSuccess() {
    breaker.failures = 0;
    breaker.openings = 0;
  }

  // ---- Limits and status ----------------------------------------------------------------

  function capFor(profileId) {
    let interval = null;
    try { interval = billing.paidPlanInterval?.(profileId) ?? null; } catch { interval = null; }
    if (interval === 'monthly') return settings.capMonthly;
    if (interval === 'yearly') return settings.capYearly;
    return Math.min(settings.capMonthly, settings.capYearly);
  }

  function limitsFor(profileId) {
    return {
      capMicroUsd: capFor(profileId),
      reserveMicroUsd: settings.reserve,
      globalCapMicroUsd: settings.globalCap,
      dailyRequests: settings.dailyRequests,
      dailyRefusals: REFUSALS_PER_DAY,
    };
  }

  // Drawings left this month (the only allowance number a client ever gets).
  function allowance(profileId) {
    const own = ledger().usage(profileId);
    const all = ledger().totals();
    let estimate = own.drawings >= 3 ? Math.ceil(own.microUsd / own.drawings)
      : all.drawings >= 5 ? Math.ceil(all.microUsd / all.drawings)
        : DEFAULT_ESTIMATE;
    estimate = clamp(estimate, 100, Math.max(100, settings.reserve));
    const free = capFor(profileId) - own.microUsd - own.reserved - settings.reserve;
    const left = free < 0 ? 0 : Math.min(999, Math.floor(free / estimate) + 1);
    const limit = left === 0 ? 'monthly'
      : own.dayRequests >= settings.dailyRequests ? 'daily'
        : own.dayRefused >= REFUSALS_PER_DAY ? 'cooling'
          : null;
    return { left, limit };
  }

  function engineStrained() {
    try { return Boolean(roomBots?.adminStatus?.()?.strained); } catch { return true; }
  }

  function paused() {
    try { return Boolean(botsPaused?.()); } catch { return true; }
  }

  // Why the owner cannot ask in this room right now, first match; null when they can.
  function reasonFor(room, member, profileId) {
    const ledgerCode = ledger().check(profileId, limitsFor(profileId));
    if (breakerOpen() || paused() || engineStrained() || ledgerCode === 'unavailable' || ledgerCode === 'global_limit') {
      return 'resting';
    }
    if (member?.muted) return 'muted';
    const block = botBlockReason(room);
    if (block === 'locked') return 'locked';
    if (block || !eligibleOwner(room, member)) return 'room_kind';
    return null;
  }

  function stateFor(profileId, room) {
    const entry = entries.get(profileId);
    if (!entry || entry.room !== room) return { phase: 'idle' };
    if (entry.phase !== 'drawing') return { phase: 'thinking' };
    return { phase: 'drawing', bot: entry.bot, area: entry.area, etaMs: entry.etaMs };
  }

  function offBody() {
    return {
      enabled: false, available: false, reason: 'off', consentVersion: AI_BUDDY_CONSENT_VERSION,
      consented: false, left: 0, limit: null, state: { phase: 'idle' },
    };
  }

  // ---- Requests in progress -----------------------------------------------------------------

  function thinkingCount() {
    let count = 0;
    for (const entry of entries.values()) if (entry.phase === 'thinking') count += 1;
    return count;
  }

  function release(entry) {
    if (entries.get(entry.profileId) === entry) entries.delete(entry.profileId);
  }

  // A drawing is over (onDone or the watchdog): one idle frame, the lock is free.
  function finishDrawing(entry, outcome) {
    if (entry.finished) return;
    entry.finished = true;
    if (entry.watchdog) timers.clear(entry.watchdog);
    entry.watchdog = null;
    try {
      broadcast(entry.room.code, { type: 'buddy_state', phase: 'idle', outcome });
    } catch {
      // A room that is gone has nobody to tell.
    }
    release(entry);
  }

  // Stop whatever the account has in progress. A thinking request is marked
  // canceled (its provider call is allowed to finish so its cost is known);
  // a drawing is ended by the engine. Returns true when something was running.
  function cancelFor(profileId, room = null) {
    const entry = entries.get(profileId);
    if (!entry || (room && entry.room !== room)) return false;
    entry.canceled = true;
    if (entry.phase === 'drawing' && entry.jobId != null) {
      try { roomBots.cancelBotPainting(entry.room, entry.jobId, 'owner'); } catch { /* the watchdog still frees the lock */ }
    }
    return true;
  }

  // A promise that rejects with server_restarting when the request is aborted.
  function abortable(promise, entry) {
    const signal = entry.controller.signal;
    if (signal.aborted) return Promise.reject(marker('server_restarting'));
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(marker('server_restarting'));
      signal.addEventListener('abort', onAbort, { once: true });
      Promise.resolve(promise).then(
        (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
        (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
      );
    });
  }

  const wait = (ms, entry) => abortable(sleep(ms, entry.controller.signal), entry);

  function sendSystemLine(room) {
    const at = now();
    const last = systemLines.get(room.code);
    if (last !== undefined && at - last < SYSTEM_LINE_GAP_MS) return;
    for (const [code, when] of systemLines) if (at - when >= SYSTEM_LINE_GAP_MS) systemLines.delete(code);
    systemLines.set(room.code, at);
    try {
      pushSystemChat(room, room.code, BUDDY_SYSTEM_LINE);
    } catch {
      // The drawing goes on without its notice line; the cursor still says who it is.
    }
  }

  function freeCharacter(room) {
    const present = room.bots instanceof Map ? room.bots : new Map();
    return CHARACTERS.find((id) => !present.has(botUserId(id))) || null;
  }

  function squareIn(found) {
    const side = Math.floor(Math.min(found.w, found.h));
    return {
      x: Math.round(found.x + (found.w - side) / 2),
      y: Math.round(found.y + (found.h - side) / 2),
      w: side,
      h: side,
    };
  }

  // A placement hint only: each coordinate falls back to the page centre and is clamped to the page.
  function nearFrom(value) {
    const pick = (raw, centre, max) => (typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, 0, max) : centre);
    const hint = value && typeof value === 'object' ? value : {};
    return { x: pick(hint.x, PAGE_CENTRE.x, CANVAS_WIDTH), y: pick(hint.y, PAGE_CENTRE.y, CANVAS_HEIGHT) };
  }

  // ---- The request (spec 4.3) ------------------------------------------------------------------

  async function ask(req, res, profileId, room) {
    const send = (status, body) => {
      if (!res.headersSent) res.status(status).json(body);
    };
    // P1 to the lock: no await in between, so one account can never pass P9 twice.
    if (!rateOk('buddy:post:' + profileId, POSTS_PER_MINUTE, 60_000)) return send(429, { error: 'slow_down' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.consentVersion !== AI_BUDDY_CONSENT_VERSION) return send(400, { error: 'consent_required' });
    const request = getBuddyRequest(body);
    if (!request) return send(400, { error: 'invalid_request' });
    if (ledger().consent(profileId)?.version !== AI_BUDDY_CONSENT_VERSION) return send(400, { error: 'consent_required' });
    const member = liveMember(room, profileId);
    const reason = reasonFor(room, member, profileId);
    if (reason === 'resting') return send(503, { error: 'unavailable' });
    if (reason) return send(409, { error: reason });
    if (roomBots.roundActive(room)) return send(409, { error: 'game_running' });
    const limits = limitsFor(profileId);
    const limitCode = ledger().check(profileId, limits);
    if (limitCode === 'monthly_limit' || limitCode === 'daily_limit' || limitCode === 'cooling_off') {
      return send(429, { error: limitCode, left: 0 });
    }
    if (limitCode) return send(503, { error: 'unavailable' });
    if (blockedLocally(request.prompt)) {
      ledger().noteRefusal(profileId);
      return send(422, { error: 'content_blocked', stage: 'prompt' });
    }
    if (entries.has(profileId)) return send(409, { error: 'busy' });
    if (thinkingCount() >= MAX_THINKING) return send(503, { error: 'server_busy' });
    if (!rateOk('buddy:ask:' + profileId, ASKS_PER_MINUTE, 60_000)) return send(429, { error: 'slow_down' });

    const entry = {
      profileId, room, phase: 'thinking', controller: new AbortController(), canceled: false,
      reservation: null, costMicroUsd: 0, unknownCost: false, settled: false, providerStarted: false,
      jobId: null, bot: null, area: null, etaMs: 0, watchdog: null, finished: false,
    };
    entries.set(profileId, entry);
    const near = nearFrom(body.near);

    // Still allowed to go on: owner present and paid, consent, room unchanged, not stopped.
    const stillEligible = () => {
      try {
        return !entry.canceled && !stopped && rooms.get(room.code) === room
          && Boolean(eligibleOwner(room, liveMember(room, profileId)))
          && ledger().consent(profileId)?.version === AI_BUDDY_CONSENT_VERSION
          && !paused();
      } catch {
        return false;
      }
    };
    const isEligible = () => stillEligible() && !breakerOpen();

    const settle = (outcome) => {
      if (entry.settled || !entry.reservation) return;
      entry.settled = true;
      ledger().settle(entry.reservation, { costMicroUsd: entry.costMicroUsd, unknownCost: entry.unknownCost, outcome });
      if (entry.costMicroUsd > entry.reservation.amount) latchCostGuard();
    };

    try {
      if (stopped) return send(503, { error: 'server_restarting' });
      // P12: room for the drawing in the history.
      if (room.history.length + HEADROOM_OPS > historyCapFor(room) - HISTORY_MARGIN
        || botOpsIn(room) + HEADROOM_OPS > BOT_OPS_CEILING) {
        return send(409, { error: 'page_full' });
      }
      // P13: an empty square, waiting for the occupancy grid if it is still being built.
      const want = { minW: AREA_MIN, minH: AREA_MIN, maxW: AREA_MAX, maxH: AREA_MAX, near };
      let found = roomBots.findFreeArea(room, want);
      for (let waited = 0; !found?.ok && found?.reason === 'not_ready' && waited < GRID_WAIT_MS; waited += GRID_STEP_MS) {
        await wait(GRID_STEP_MS, entry);
        found = roomBots.findFreeArea(room, want);
      }
      if (!found?.ok) {
        if (found?.reason === 'no_space' || found?.reason === 'room_kind') return send(409, { error: found.reason });
        return send(503, { error: 'not_ready' });
      }
      if (stopped || entry.controller.signal.aborted) return send(503, { error: 'server_restarting' });
      if (!stillEligible()) return send(403, { error: 'not_eligible' });

      // P14: reserve.
      try {
        entry.reservation = ledger().begin(profileId, limits);
      } catch (error) {
        if (error?.status === 429) return send(429, { error: error.code, left: 0 });
        return send(503, { error: 'unavailable' });
      }

      // P15 to P17: the provider pipeline, raced against the hang guard and the shutdown stop.
      let plan;
      entry.providerStarted = true;
      const onUsage = (value) => {
        if (entry.settled) return;
        if (value === null || typeof value !== 'number' || !Number.isFinite(value) || value < 0) entry.unknownCost = true;
        else entry.costMicroUsd += Math.ceil(value);
      };
      let hang = null;
      let onHang = null;
      try {
        const pipeline = Promise.resolve().then(() => planDrawingImpl({ prompt: request.prompt }, {
          apiKey: settings.apiKey, model: settings.model, fallbackModel: settings.fallbackModel,
          reasoningEffort: settings.reasoningEffort, fetchImpl, isEligible, onUsage,
          signal: entry.controller.signal, timeoutMs: PROVIDER_BUDGET_MS,
        }));
        pipeline.catch(() => {}); // a late failure after the race is over is not unhandled
        hang = timeoutSignal(HANG_GUARD_MS);
        const guard = new Promise((_resolve, reject) => {
          onHang = () => reject(marker('hang'));
          if (hang.aborted) onHang();
          else hang.addEventListener('abort', onHang, { once: true });
        });
        ({ plan } = await abortable(Promise.race([pipeline, guard]), entry));
        if (!plan || !Array.isArray(plan.strokes)) throw marker('bad_plan');
      } catch (caught) {
        // Once the server is stopping, whatever the pipeline threw is the stop.
        const error = stopped && entry.controller.signal.aborted ? marker('server_restarting') : caught;
        const code = error?.code;
        if (code === 'server_restarting' || code === 'hang') entry.unknownCost = true; // a call was in flight
        if (code === 'server_restarting') {
          settle('failed');
          return send(503, { error: 'server_restarting' });
        }
        // The three outcomes the typed words decide are charged in full when their cost is unknown, but
        // never open the site-wide breaker: one person must not be able to rest Buddy for everyone (5.7, 7.5).
        if (code === 'content_blocked') {
          settle('refused');
          const stage = ['prompt', 'review', 'plan'].includes(error.stage) ? error.stage : 'plan';
          return send(422, { error: 'content_blocked', stage });
        }
        if (code === 'review_unclear') {
          settle('failed');
          return send(422, { error: 'content_blocked', stage: 'review' });
        }
        if (code === 'bad_plan') {
          settle('failed');
          log('[ai-buddy] bad_plan');
          return send(422, { error: 'bad_plan' });
        }
        if (code === 'not_eligible') {
          settle('failed');
          if (entry.unknownCost) openBreaker('no_cost', BREAKER.no_cost);
          return send(403, { error: 'not_eligible' });
        }
        // provider_unavailable, the hang guard, or anything unexpected.
        settle('failed');
        const status = Number.isInteger(error?.httpStatus) ? error.httpStatus : 'none';
        log(`[ai-buddy] provider_unavailable ${code === 'hang' ? 'timeout' : status}`);
        providerFailure(code === 'hang' ? null : error);
        return send(502, { error: 'provider_failed' });
      } finally {
        if (hang && onHang) hang.removeEventListener('abort', onHang);
      }
      // A valid plan came back: charge what was reported.
      settle('drawing');
      providerSuccess();
      if (entry.unknownCost) openBreaker('no_cost', BREAKER.no_cost);

      // P18: still eligible.
      if (!stillEligible()) return send(403, { error: 'not_eligible' });

      // P19: place and queue, retrying a busy engine for a while.
      for (let waited = 0; ; waited += ENQUEUE_STEP_MS) {
        if (stopped || entry.controller.signal.aborted) return send(503, { error: 'server_restarting' });
        if (!stillEligible()) return send(403, { error: 'not_eligible' });
        let retry = false;
        const again = roomBots.findFreeArea(room, want);
        if (again?.ok) {
          const area = squareIn(again.area);
          const strokes = planToStrokes(plan, area, { isWarm: isSkinLikeHex });
          if (!strokes.length) {
            log('[ai-buddy] bad_plan');
            return send(422, { error: 'bad_plan' });
          }
          const charId = freeCharacter(room);
          if (!charId) {
            retry = true;
          } else {
            const result = roomBots.enqueueBotPainting(room, {
              botId: charId,
              name: BUDDY_NAME,
              strokes: strokes.map(({ brush, color, size, points }) => ({ brush, color, size, points })),
              area,
              onDone: (done) => {
                if (entry.jobId !== null && done?.jobId !== undefined && done.jobId !== entry.jobId) return;
                finishDrawing(entry, done?.status === 'done' ? 'done' : 'stopped');
              },
            });
            if (result?.ok) {
              const id = botUserId(charId);
              const character = BOTS.find((bot) => bot.id === charId);
              const live = room.bots instanceof Map ? room.bots.get(id) : null;
              entry.phase = 'drawing';
              entry.jobId = result.jobId;
              entry.area = area;
              entry.etaMs = Math.max(0, Math.round(Number(result.etaMs) || 0));
              entry.bot = {
                id,
                name: typeof live?.name === 'string' && live.name ? live.name : BUDDY_LABEL,
                color: typeof live?.color === 'string' ? live.color : character.tag,
              };
              const watchdogMs = Math.min(entry.etaMs + WATCHDOG_EXTRA_MS, WATCHDOG_MAX_MS);
              entry.watchdog = timers.set(() => {
                entry.watchdog = null;
                if (entry.finished) return;
                try { roomBots.cancelBotPainting(room, entry.jobId, 'timeout'); } catch { /* freed below */ }
                finishDrawing(entry, 'stopped');
              }, watchdogMs);
              try {
                broadcast(room.code, { type: 'buddy_state', phase: 'drawing', bot: entry.bot, area, etaMs: entry.etaMs });
              } catch {
                // Nothing to tell when nobody is listening.
              }
              sendSystemLine(room);
              const { left } = allowance(profileId);
              return send(200, { status: 'drawing', bot: entry.bot, area, etaMs: entry.etaMs, left });
            }
            const why = typeof result?.reason === 'string' ? result.reason : 'unknown';
            if (why === 'not_ready' || why === 'busy' || why === 'server_busy') retry = true;
            else {
              log(`[ai-buddy] enqueue refused: ${LOG_CODE.test(why) ? why : 'unknown'}`);
              return send(503, { error: 'cant_draw' });
            }
          }
        } else if (again?.reason === 'not_ready') {
          retry = true;
        } else if (again?.reason === 'no_space') {
          return send(409, { error: 'no_space' });
        } else {
          log(`[ai-buddy] enqueue refused: ${LOG_CODE.test(again?.reason) ? again.reason : 'unknown'}`);
          return send(503, { error: 'cant_draw' });
        }
        if (!retry || waited >= ENQUEUE_WAIT_MS) {
          log('[ai-buddy] enqueue refused: timeout');
          return send(503, { error: 'cant_draw' });
        }
        await wait(ENQUEUE_STEP_MS, entry);
      }
    } catch (error) {
      if (error?.code === 'server_restarting') {
        return send(503, { error: 'server_restarting' });
      }
      if (entry.providerStarted && !entry.settled) entry.unknownCost = true;
      settle('failed');
      return send(503, { error: 'unavailable' });
    } finally {
      // Settled already on every path that reached the provider; this is the
      // guard for an unexpected exit.
      if (entry.reservation && !entry.settled) {
        if (entry.providerStarted) entry.unknownCost = true;
        settle('failed');
      }
      if (entry.phase !== 'drawing') release(entry);
    }
  }

  // ---- Routes --------------------------------------------------------------------------------

  function privateHeaders(res) {
    res.set('Cache-Control', 'private, no-store');
    res.vary('Authorization');
  }

  async function profileOf(req) {
    try {
      const found = await identity(req);
      return typeof found?.profileId === 'string' && found.profileId ? found.profileId : null;
    } catch {
      return null;
    }
  }

  function paid(profileId) {
    try { return Number(billing.aiColoringPaidUntil(profileId)) > 0; } catch { return false; }
  }

  function registerRoutes(app) {
    // The common gate, G1 to G6 (spec 4.1).
    app.all(ROOM_ROUTE, async (req, res, next) => {
      // HEAD is answered by the GET route in Express, so it passes the same gate as GET.
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') return next();
      privateHeaders(res);
      if (!accountsConfigured) return res.status(503).json({ error: 'accounts_unconfigured' });
      if (!rateOk('buddy:ip:' + clientIp(req), IP_PER_MINUTE, 60_000)) return res.status(429).json({ error: 'slow_down' });
      if (!on) {
        if (method === 'GET') return res.json(offBody()); // before any token is read
        if (method === 'POST') return res.status(503).json({ error: 'unavailable' });
      }
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'unauthorized' });
      const code = String(req.params.code || '').toUpperCase();
      const room = ROOM_CODE.test(code) ? rooms.get(code) : null;
      if (!room || room.audience !== 'friends' || room.ownerProfileId !== profileId || !liveMember(room, profileId)) {
        return res.status(403).json({ error: 'not_eligible' });
      }
      if (method !== 'DELETE' && !paid(profileId)) return res.status(403).json({ error: 'not_eligible' });
      res.locals.buddyProfile = profileId;
      res.locals.buddyRoom = room;
      return next();
    });

    app.get(ROOM_ROUTE, (_req, res) => {
      const profileId = res.locals.buddyProfile;
      const room = res.locals.buddyRoom;
      // Only the gate sets these; a request that did not pass it gets nothing.
      if (!profileId || !room) return res.status(401).json({ error: 'unauthorized' });
      if (!rateOk('buddy:get:' + profileId, READS_PER_MINUTE, 60_000)) return res.status(429).json({ error: 'slow_down' });
      try {
        const reason = reasonFor(room, liveMember(room, profileId), profileId);
        const { left, limit } = allowance(profileId);
        return res.json({
          enabled: true,
          available: reason === null,
          reason,
          consentVersion: AI_BUDDY_CONSENT_VERSION,
          consented: ledger().consent(profileId)?.version === AI_BUDDY_CONSENT_VERSION,
          left,
          limit,
          state: stateFor(profileId, room),
        });
      } catch {
        return res.status(503).json({ error: 'unavailable' });
      }
    });

    app.post(ROOM_ROUTE, async (req, res) => {
      if (!res.locals.buddyProfile || !res.locals.buddyRoom) return res.status(401).json({ error: 'unauthorized' });
      try {
        await ask(req, res, res.locals.buddyProfile, res.locals.buddyRoom);
      } catch {
        if (!res.headersSent) res.status(503).json({ error: 'unavailable' });
      }
    });

    app.delete(ROOM_ROUTE, (_req, res) => {
      if (!res.locals.buddyProfile || !res.locals.buddyRoom) return res.status(401).json({ error: 'unauthorized' });
      const stoppedOne = cancelFor(res.locals.buddyProfile, res.locals.buddyRoom);
      res.json({ ok: true, stopped: stoppedOne });
    });

    app.put(CONSENT_ROUTE, async (req, res) => {
      privateHeaders(res);
      if (!accountsConfigured) return res.status(503).json({ error: 'accounts_unconfigured' });
      if (!rateOk('buddy:ip:' + clientIp(req), IP_PER_MINUTE, 60_000)) return res.status(429).json({ error: 'slow_down' });
      if (!on) return res.status(503).json({ error: 'unavailable' });
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'unauthorized' });
      if (!paid(profileId)) return res.status(403).json({ error: 'not_eligible' });
      if (!rateOk('buddy:consent:' + profileId, CONSENT_CHANGES, CONSENT_WINDOW_MS)) {
        return res.status(429).json({ error: 'slow_down' });
      }
      if (req.body?.consentVersion !== AI_BUDDY_CONSENT_VERSION) return res.status(400).json({ error: 'consent_required' });
      try {
        ledger().grantConsent(profileId, AI_BUDDY_CONSENT_VERSION);
      } catch (error) {
        if (error?.code === 'consent_required') return res.status(400).json({ error: 'consent_required' });
        return res.status(503).json({ error: error?.code === 'storage_failed' ? 'storage_failed' : 'unavailable' });
      }
      return res.json({ consented: true });
    });

    // Turning Buddy off is never gated on payment or on the feature switch.
    app.delete(CONSENT_ROUTE, async (req, res) => {
      privateHeaders(res);
      if (!accountsConfigured) return res.status(503).json({ error: 'accounts_unconfigured' });
      if (!rateOk('buddy:ip:' + clientIp(req), IP_PER_MINUTE, 60_000)) return res.status(429).json({ error: 'slow_down' });
      const profileId = await profileOf(req);
      if (!profileId) return res.status(401).json({ error: 'unauthorized' });
      if (!rateOk('buddy:consent:' + profileId, CONSENT_CHANGES, CONSENT_WINDOW_MS)) {
        return res.status(429).json({ error: 'slow_down' });
      }
      cancelFor(profileId);
      try {
        ledger().revokeConsent(profileId);
      } catch {
        return res.status(503).json({ error: 'storage_failed' });
      }
      return res.json({ consented: false });
    });

    app.get(ADMIN_ROUTE, (req, res) => {
      if (!adminGuard(req, res)) return undefined;
      res.set('Cache-Control', 'no-store');
      try {
        return res.json(adminStatus());
      } catch {
        return res.status(503).json({ error: 'unavailable' });
      }
    });
  }

  // ---- Operator numbers (no hashes, no room codes, no text) ---------------------------------------

  function adminStatus() {
    const store = ledger();
    const totals = store.totals();
    const usd = (micro) => micro / 1e6;
    const open = breakerOpen();
    return {
      enabled: on,
      requires: {
        flag: settings.requires.flag,
        accounts: Boolean(accountsConfigured),
        billing: settings.requires.billing,
        key: settings.requires.key,
        bots: settings.requires.bots,
      },
      model: settings.model,
      fallbackModel: settings.fallbackModel,
      reasoningEffort: settings.reasoningEffort,
      caps: {
        monthlyPlanUsd: usd(settings.capMonthly),
        yearlyPlanUsd: usd(settings.capYearly),
        requestUsd: usd(settings.reserve),
        globalUsd: usd(settings.globalCap),
        dailyRequests: settings.dailyRequests,
      },
      month: totals.month,
      totals: {
        usd: usd(totals.microUsd),
        reservedUsd: usd(totals.reserved),
        requests: totals.requests,
        drawings: totals.drawings,
        refused: totals.refused,
        failed: totals.failed,
        subscribers: totals.subscribers,
        averageDrawingUsd: totals.drawings ? usd(Math.round(totals.microUsd / totals.drawings)) : 0,
      },
      breaker: {
        open,
        reason: open ? breaker.reason : null,
        until: open && !breaker.latched ? breaker.openUntil : null,
      },
      inFlight: entries.size,
      broken: store.broken(),
    };
  }

  // ---- Erasure and shutdown ------------------------------------------------------------------------

  // Account deletion: stop what is in progress, then erase the rows. Throws
  // (503 storage_failed) when a record of the account may remain.
  function scrub(profileId) {
    cancelFor(profileId);
    ledger().scrub(profileId);
  }

  // Called from shutdown() before server.close(): answer every held request
  // now. Drawings are left to the engine's own shutdown step. Idempotent.
  function stop() {
    if (stopped) return;
    stopped = true;
    for (const entry of entries.values()) {
      if (entry.phase === 'thinking') entry.controller.abort();
    }
  }

  return { enabled: on, registerRoutes, scrub, stop, adminStatus };
}
