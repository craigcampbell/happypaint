// The always-on AI chat check (chat spec 5.4 to 5.8): every typed message in every room that has chat, from guests
// and accounts alike, is checked by a model before anyone else sees it, whenever the server has its dedicated
// OpenRouter key. There is no switch for hosts, owners, members, visitors or moderators; the operator's
// CHAT_CHECK_ENABLED=false is the one way to stop the calls (an outage or a cost emergency). When the AI check
// cannot run, chat goes on through the strict filters (the gate): never unchecked, never off for everyone.
//
// This module is the service: the settings, the site state machine, the breaker, the sender and network limits,
// the in-flight caps, the second look at cool-offs, the calls (hedge and fallback model), the charge, the reports,
// host alerts and glass-room events of the model's verdicts, the webhook, the budget and fallback alerts, the admin
// routes, stop() and scrub(). The ledger is server/chatCheckStore.js; one call is server/chatCheckProvider.js; the
// pipeline that calls check() is server/chatPipeline.js, and cool-off counting lives there (at release).
//
// Every server helper arrives by injection, like server/aiBuddy.js. Construction is harmless: no I/O, no timer, no
// call to any injected function, and no throw on any environment value. Nothing here ever sends a frame to a room:
// the site's state changes are seen only on /admin and in the server log ("seamless").
import { createHash } from 'node:crypto';
import {
  CHAT_CHECK_CATEGORIES, CHAT_CHECK_VERDICTS, CHAT_FALLBACK_ALERT_REASONS, CHAT_IN_FLIGHT, CHAT_IN_FLIGHT_ROUND,
  chatHostLabel, chatStateText,
} from '../src/data/chatCheck.js';
import {
  CHAT_CHECK_DEADLINE_MS, DEFAULT_CHAT_CHECK_FALLBACK, DEFAULT_CHAT_CHECK_MODEL, DEFAULT_CHAT_CHECK_PROVIDERS,
  buildChatCheckInput, chatCheckModelFamily, chatCheckRoomKind, chatCheckWantsFallback, checkMessage,
} from './chatCheckProvider.js';
import { CHAT_CHECK_TOTALS, createChatCheckStore } from './chatCheckStore.js';
import { chatAuthorKey } from './chatPipeline.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Constants, not settings (spec 9): the public copy states them.
export const CHAT_CHECK_IN_FLIGHT = Object.freeze({ room: 12, ip: 24, site: 64 }); // per sender: src/data/chatCheck.js
// Hedged second request (D14b): at the running p90 of recent check latencies, bounded; 1,500 ms until 20 are known.
export const CHAT_CHECK_HEDGE = Object.freeze({ minMs: 600, maxMs: 1_500, firstMs: 1_500, samples: 20, maxSiteInFlight: 48, maxSpentShare: 0.8 });
export const CHAT_CHECK_BREAKER = Object.freeze({
  keyLimitMs: 30 * MINUTE, badKeyMs: 60 * MINUTE, rateMs: MINUTE, providerMs: Object.freeze([5 * MINUTE, 15 * MINUTE, 60 * MINUTE]), failures: 5,
});
export const CHAT_CHECK_FALLBACK_ALERT_MS = 10 * MINUTE;
export const CHAT_CHECK_TRY_SENTENCE = 'can someone help me color the dragon';
export const CHAT_CHECK_TRY_PER_HOUR = 6;
// The urgent report categories (5.7): hate is urgent because it is the owner's first priority.
export const CHAT_CHECK_URGENT_REFUSALS = Object.freeze(['sexual', 'grooming', 'threat', 'contact_request', 'hate', 'self_harm']);
export const CHAT_CHECK_URGENT_REPORTS = Object.freeze(['self_harm', 'grooming']);
export const CHAT_CHECK_WEBHOOK = Object.freeze({
  urgent: 'Drawesome: an urgent chat report is waiting in the moderation console.',
  budget: (threshold) => `Drawesome: chat checks have used ${threshold}% of this month's budget.${threshold >= 100 ? ' Chat now uses the strict filters until the 1st.' : ''}`,
  fallback: (reasonText) => `Drawesome: chat checks are not running (${reasonText}); chat uses the strict filters.`,
});

const SWEEP_MS = MINUTE;
const LATENCIES_KEPT = 500;
const OUTCOMES_KEPT = 200;
const PROVIDERS_KEPT = 50;
const UNCLEAR_WARNING_SHARE = 0.02;
const COUNTER_MAX = 50_000; // guest and network day counters, each (4.5)
const ROOMS_TRACKED = 5_000;
const ROOM_RING = 2_000;
const WEBHOOK_TIMEOUT_MS = 5_000;
const WEBHOOK_URGENT_GAP_MS = 5 * MINUTE;
const WEBHOOK_FALLBACK_GAP_MS = HOUR;
const WEBHOOK_ERROR_LOG_GAP_MS = HOUR;
const STOP_WAIT_MS = 1_000;
const PLANNING_COST_MICRO_USD = 138; // one check at planning size with hedges (8.1), until the month has its own average
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
const PROVIDER_SLUG = /^[a-z0-9-]{2,40}$/;
const SENDER_KEY = /^(pb|dev|ip):[A-Za-z0-9:._-]{1,96}$/;
const MAX_PROVIDERS = 4;

const hash = (value) => createHash('sha256').update(String(value)).digest('hex');
const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const usd = (micro) => Math.round(Number(micro) || 0) / 1e6;
const money = (micro) => `$${(Math.round(Number(micro) || 0) / 1e6).toFixed(2)}`;
const emptyTotals = () => Object.fromEntries(CHAT_CHECK_TOTALS.map((field) => [field, 0]));

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

// Three significant figures, for "about 28,700 checks left".
function roughly(n) {
  const value = Math.max(0, Math.floor(n));
  if (value < 1000) return value;
  const step = 10 ** (Math.floor(Math.log10(value)) - 2);
  return Math.round(value / step) * step;
}

function monthBounds(ms) {
  const date = new Date(ms);
  const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const end = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
  return { start, end };
}

// Settings (spec 9): a value is used only when it parses into its allowed range; otherwise it is logged once and
// the default used. Under NODE_ENV=test the daily limits may go down to 1, so a test can reach them.
export function readChatCheckSettings(env, log = () => {}) {
  const source = env && typeof env === 'object' ? env : {};
  const raw = (name) => {
    try {
      const value = source[name];
      return typeof value === 'string' ? value.trim() : undefined;
    } catch {
      return undefined;
    }
  };
  const testing = raw('NODE_ENV') === 'test';
  const ignored = (name) => log(`[chat-check] ignoring ${name}: not a valid value`);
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
  let enabled = true;
  const enabledText = raw('CHAT_CHECK_ENABLED');
  if (enabledText === 'false') enabled = false;
  else if (enabledText && enabledText !== 'true') ignored('CHAT_CHECK_ENABLED');
  let providerOrder = [...DEFAULT_CHAT_CHECK_PROVIDERS];
  const orderText = raw('CHAT_CHECK_PROVIDER_ORDER');
  if (orderText) {
    const slugs = orderText.split(',').map((slug) => slug.trim()).filter(Boolean);
    if (slugs.length && slugs.length <= MAX_PROVIDERS && slugs.every((slug) => PROVIDER_SLUG.test(slug))) providerOrder = [...new Set(slugs)];
    else ignored('CHAT_CHECK_PROVIDER_ORDER');
  }
  let webhookUrl = '';
  const hookText = raw('MOD_ALERT_WEBHOOK_URL');
  if (hookText) {
    try {
      const url = new URL(hookText);
      if (url.protocol === 'https:' && !url.username && !url.password) webhookUrl = url.href;
      else ignored('MOD_ALERT_WEBHOOK_URL');
    } catch {
      ignored('MOD_ALERT_WEBHOOK_URL');
    }
  }
  const micro = (value) => Math.round(value * 1e6);
  return {
    gateFlag: raw('CHAT_GATE_ENABLED') === 'true',
    enabled,
    // The check's own key only: it never falls back to OPENROUTER_API_KEY (D11).
    apiKey: raw('CHAT_CHECK_OPENROUTER_API_KEY') || '',
    model: modelId('CHAT_CHECK_MODEL', DEFAULT_CHAT_CHECK_MODEL, false),
    // An explicitly empty fallback means "no fallback".
    fallbackModel: modelId('CHAT_CHECK_FALLBACK_MODEL', DEFAULT_CHAT_CHECK_FALLBACK, true),
    providerOrder,
    capMicroUsd: micro(number('CHAT_CHECK_GLOBAL_MONTHLY_USD', 20, 0, 1000)),
    dayFloor: number('CHAT_CHECK_DAY_FLOOR', 0.5, 0, 1),
    dailyAccount: number('CHAT_CHECK_DAILY_PER_ACCOUNT', 600, testing ? 1 : 50, 5000, true),
    dailyGuest: number('CHAT_CHECK_DAILY_PER_GUEST', 400, testing ? 1 : 50, 5000, true),
    dailyIp: number('CHAT_CHECK_DAILY_PER_IP', 5000, testing ? 1 : 500, 100_000, true),
    reserveMicroUsd: micro(number('CHAT_CHECK_MAX_CHECK_USD', 0.001, 0.0001, 0.05)),
    webhookUrl,
  };
}

// The audit line's field for a line the model checked and that was delivered (4.4).
export function chatCheckAuditField(check) {
  if (!check || !CHAT_CHECK_VERDICTS.includes(check.verdict)) return {};
  return { check: { v: check.verdict, c: check.category, m: check.model ?? null } };
}

const defaultTimers = {
  set(fn, ms) {
    const handle = setTimeout(fn, ms);
    handle.unref?.();
    return handle;
  },
  clear(handle) { clearTimeout(handle); },
};

// The sender's keys as the site block list writes them (server.js passes its own, sanitized).
function defaultSenderKeys(user) {
  const keys = [];
  if (user?.profileId) keys.push(`pb:${user.profileId}`);
  if (user?.deviceKey) keys.push(`dev:${user.deviceKey}`);
  if (!keys.length && user?.ip) keys.push(`ip:${user.ip}`);
  return keys;
}
const defaultLiveRound = (room) => Boolean(room?.gameEnabled && room.game && room.game.phase === 'playing');

// A day counter in memory (guests by device, deviceless guests and networks by address): reset at 00:00 UTC, at
// most COUNTER_MAX keys, oldest dropped. Keys are hashes; no address, hashed or not, is ever written to disk.
function dayCounter(now) {
  let day = '';
  const map = new Map();
  const roll = () => {
    const today = dayOf(now());
    if (today !== day) {
      day = today;
      map.clear();
    }
  };
  return {
    get(key) {
      roll();
      return map.get(key) || 0;
    },
    add(key) {
      roll();
      const value = (map.get(key) || 0) + 1;
      map.delete(key);
      if (map.size >= COUNTER_MAX) map.delete(map.keys().next().value);
      map.set(key, value);
      return value;
    },
    size() {
      roll();
      return map.size;
    },
  };
}

export function createChatCheck({
  dataDir, env,
  isHost = () => false, coolOffs = null, senderKeys = defaultSenderKeys, liveRound = defaultLiveRound,
  // The room chat reports server.js already files for the gate (server/autoReports.js), shared so one budget
  // covers both, and its context builder (roomChatReportCtx); the glass-room event, the host alert and the
  // support note are server.js's chatModEvent, chatHostAlert and sendPersonalChatLine.
  reports = null, reportCtx = null, refusedLine = null,
  modEvent = () => {}, hostAlert = () => {}, supportNote = () => {},
  rooms = null, rateOk = () => true, adminGuard = () => false, gateStats = () => null,
  // optional, for tests:
  now = () => Date.now(), fetchImpl = null, timers = defaultTimers, store = null, checkImpl = checkMessage,
  log = console,
} = {}) {
  const say = (level, line) => {
    try {
      if (typeof log === 'function') log(line);
      else (log?.[level] || log?.log || console.log).call(log, line);
    } catch {
      // Logging never breaks chat.
    }
  };
  let settings;
  try {
    settings = readChatCheckSettings(env, (line) => say('warn', line));
  } catch {
    settings = readChatCheckSettings({});
  }
  const keySet = Boolean(settings.apiKey);
  // The AI check needs the gate: with the key, the gate runs whatever CHAT_GATE_ENABLED or CHAT_CHECK_ENABLED say,
  // so the operator's outage switch falls back to the strict filters, never to today's word filter (D6).
  const gateOn = settings.gateFlag || keySet;

  let ledgerStore = store;
  const ledger = () => {
    if (!ledgerStore) {
      ledgerStore = createChatCheckStore(dataDir, {
        now, capMicroUsd: settings.capMicroUsd, reserveMicroUsd: settings.reserveMicroUsd, dayFloor: settings.dayFloor,
        timers, log: (line) => say('warn', line),
      });
    }
    return ledgerStore;
  };

  let current = null; // { mode, reason, since }
  let everChecked = false;
  let fallbackAlert = null; // { reason, since, at } while that episode lasts
  let costGuard = false;
  let stopped = false;
  let stopPromise = null;
  let sweepTimer = null;
  const controllers = new Set(); // the deadline of every check whose calls still run; stop() aborts them all
  const breaker = { openUntil: 0, reason: null, failures: 0, openings: 0, timer: null };
  const flight = { sender: new Map(), room: new Map(), ip: new Map(), site: 0 };
  const guests = dayCounter(now);
  const networks = dayCounter(now);
  const latencies = []; // { ms, provider, reasoning }
  const outcomes = []; // the last OUTCOMES_KEPT check outcomes
  const roomChecks = new Map(); // room code -> check times in the last hour
  const activeChecks = new Set();
  const memoryTotals = emptyTotals(); // the month's counts when there is no key (nothing is written then)
  let today = null;
  const hook = { lastUrgent: -Infinity, lastFallback: -Infinity, lastError: -Infinity };

  // ---- Counts ---------------------------------------------------------------------------------------

  function todayStats() {
    const date = dayOf(now());
    if (!today || today.date !== date) {
      today = { date, totals: emptyTotals(), limits: { dailyAccount: 0, dailyGuest: 0, networkLimited: 0, busy: 0 } };
    }
    return today;
  }

  function count(field) {
    todayStats().totals[field] += 1;
    if (keySet) {
      try { ledger().countOutcome(field); } catch { /* a count is best effort */ }
    } else {
      memoryTotals[field] += 1;
    }
  }

  function limitHit(name) {
    todayStats().limits[name] += 1;
  }

  function remember(outcome) {
    outcomes.push(outcome);
    if (outcomes.length > OUTCOMES_KEPT) outcomes.shift();
  }

  // ---- The site state (5.4) --------------------------------------------------------------------------

  const filters = (reason) => ({ mode: 'filters', reason });

  function breakerOpen() {
    return breaker.openUntil > now();
  }

  function computeState() {
    if (!settings.gateFlag && !keySet) return { mode: 'legacy', reason: null };
    if (!keySet) return filters('not_configured');
    if (!settings.enabled) return filters('switched_off');
    const book = ledger();
    if (book.broken()) return filters('ledger');
    if (costGuard) return filters('cost_guard');
    if (breakerOpen()) return filters(breaker.reason || 'provider');
    const code = book.check({ withHeld: false });
    if (code === 'broken') return filters('ledger');
    if (code === 'month_limit') return filters('budget');
    if (code === 'day_limit') return filters('day_share');
    return { mode: 'checked', reason: null };
  }

  const resumesOn = () => new Date(monthBounds(now()).end).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  const stateText = (mode, reason) => chatStateText(mode, reason, { capUsd: usd(settings.capMicroUsd), resumesOn: resumesOn() });

  // The state, recomputed on every look; a change writes one log line and nothing else (no room hears of it).
  function state() {
    let next;
    try {
      next = computeState();
    } catch {
      next = keySet || settings.gateFlag ? filters('ledger') : { mode: 'legacy', reason: null };
    }
    const at = now();
    if (!current) {
      current = { ...next, since: at };
    } else if (current.mode !== next.mode || current.reason !== next.reason) {
      current = { ...next, since: at };
      fallbackAlert = null;
      if (next.mode === 'checked') say('info', '[chat-check] checking every message again');
      else say('info', `[chat-check] strict filters: ${next.reason} (${new Date(at).toISOString().slice(0, 16)}Z)`);
    }
    if (current.mode === 'checked') everChecked = true;
    maybeFallbackAlert(at);
    if (keySet) ensureSweep();
    return { mode: current.mode, reason: current.reason, since: current.since };
  }

  // The strict filters for 10 minutes, for a reason the owner may not know about, after the AI check ran in this
  // process: a red banner, one log line, and the webhook at most once an hour (budget has its 100% alert,
  // day_share is planned pacing and switched_off is the operator's own act).
  function maybeFallbackAlert(at) {
    if (fallbackAlert || !everChecked || current.mode !== 'filters') return;
    if (!CHAT_FALLBACK_ALERT_REASONS.includes(current.reason) || at - current.since < CHAT_CHECK_FALLBACK_ALERT_MS) return;
    fallbackAlert = { reason: current.reason, since: current.since, at };
    const text = stateText('filters', current.reason);
    say('warn', `[chat-check] AI checks are not running: ${text}. Chat uses the strict filters.`);
    if (at - hook.lastFallback >= WEBHOOK_FALLBACK_GAP_MS) {
      hook.lastFallback = at;
      postWebhook(CHAT_CHECK_WEBHOOK.fallback(text));
    }
  }

  // A sweep every minute while the key is set: the day and month rolls, a breaker that closed, the fallback alert,
  // and a ledger write that failed earlier.
  function ensureSweep() {
    if (sweepTimer || stopped) return;
    sweepTimer = timers.set(() => {
      sweepTimer = null;
      if (stopped) return;
      try {
        state();
        ledgerStore?.flush();
      } catch {
        // The next sweep tries again.
      }
      ensureSweep();
    }, SWEEP_MS);
  }

  // ---- The breaker (5.5) ------------------------------------------------------------------------------

  function openBreaker(reason, ms) {
    breaker.reason = reason;
    breaker.openUntil = now() + ms;
    say('warn', `[chat-check] breaker open: ${reason} for ${Math.round(ms / MINUTE)} min`);
    if (breaker.timer) timers.clear(breaker.timer);
    breaker.timer = timers.set(() => {
      breaker.timer = null;
      if (!stopped) state();
    }, ms);
    state();
  }

  // A check that failed. A 402, or a 403 with a limit source, is the key's limit; a 401 a refused key; a 429 the
  // provider's rate; five other failures in a row open it for 5, 15, then 60 minutes.
  function noteFailure(errors) {
    const list = Array.isArray(errors) ? errors.filter(Boolean) : [];
    const has = (test) => list.some(test);
    if (has((e) => e.httpStatus === 402 || (e.httpStatus === 403 && e.limitSource))) return openBreaker('key_limit', CHAT_CHECK_BREAKER.keyLimitMs);
    if (has((e) => e.httpStatus === 401)) return openBreaker('bad_key', CHAT_CHECK_BREAKER.badKeyMs);
    if (has((e) => e.httpStatus === 429)) return openBreaker('provider', CHAT_CHECK_BREAKER.rateMs);
    breaker.failures += 1;
    if (breaker.failures >= CHAT_CHECK_BREAKER.failures) {
      breaker.failures = 0;
      breaker.openings += 1;
      const steps = CHAT_CHECK_BREAKER.providerMs;
      return openBreaker('provider', steps[Math.min(breaker.openings, steps.length) - 1]);
    }
    return undefined;
  }

  function noteSuccess() {
    breaker.failures = 0;
    breaker.openings = 0;
  }

  function latchCostGuard() {
    if (costGuard) return;
    costGuard = true;
    say('warn', '[chat-check] a check cost more than its reservation: strict filters until a restart (check the model price)');
    state();
  }

  // ---- The ledger and the budget alerts (D25) -----------------------------------------------------------

  function chargeCall(reservation, cost) {
    const known = typeof cost === 'number' && Number.isFinite(cost) && cost >= 0;
    let charged = 0;
    try {
      ({ charged } = ledger().settle(reservation, { costMicroUsd: known ? cost : null, unknownCost: !known }));
    } catch {
      charged = 0;
    }
    if (known && cost > reservation.amount) latchCostGuard();
    checkBudgetAlerts();
    return charged;
  }

  function projection(u) {
    const at = now();
    const { start, end } = monthBounds(at);
    const rate = u.spent / Math.max(HOUR, at - start); // micro-dollars a millisecond so far
    const projected = Math.round(u.spent + rate * Math.max(0, end - at));
    let runsOutOn = null;
    if (u.cap > 0 && projected > u.cap && rate > 0) runsOutOn = dayOf(Math.min(end - 1, at + Math.max(0, u.cap - u.spent) / rate));
    // Spend never passes the cap (checks pause first), so neither does the figure shown.
    return { micro: u.cap > 0 ? Math.min(projected, u.cap) : projected, runsOutOn };
  }

  function checksLeft(u) {
    // Once a reservation no longer fits, checks are paused for the month: none are left.
    if (u.cap > 0 && u.spent + (u.reserve || 0) > u.cap) return 0;
    const average = u.totals.checks >= 20 && u.spent > 0 ? u.spent / u.totals.checks : PLANNING_COST_MICRO_USD;
    return roughly(Math.max(0, u.cap - u.spent) / Math.max(1, average));
  }

  function budgetLine(threshold, u) {
    const head = `[chat-check] ${threshold}% of this month's ${money(u.cap)} chat-check budget used (${money(u.spent)})`;
    if (threshold >= 100) {
      return `${head}; AI checks are paused until ${dayOf(monthBounds(now()).end)}: chat uses the strict filters.`;
    }
    const p = projection(u);
    const rate = p.runsOutOn ? `at this rate it runs out on ${p.runsOutOn}.` : `at this rate it lasts the month (${money(p.micro)} by month end).`;
    return `${head}; about ${checksLeft(u).toLocaleString('en-US')} checks left; ${rate}`;
  }

  function checkBudgetAlerts() {
    if (!keySet) return;
    let crossed = [];
    try { crossed = ledger().crossedAlerts(); } catch { crossed = []; }
    if (!crossed.length) return;
    const u = ledger().usage();
    for (const threshold of crossed) {
      say('warn', budgetLine(threshold, u));
      postWebhook(CHAT_CHECK_WEBHOOK.budget(threshold));
    }
    state();
  }

  // ---- The webhook (5.7): one fixed sentence, never a room, a name or a text ------------------------------

  function postWebhook(text) {
    if (!settings.webhookUrl || stopped) return;
    const controller = new AbortController();
    const handle = timers.set(() => controller.abort(), WEBHOOK_TIMEOUT_MS);
    const send = fetchImpl || globalThis.fetch;
    Promise.resolve()
      .then(() => send(settings.webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
        redirect: 'error',
        signal: controller.signal,
      }))
      .then(async (response) => {
        try { await response?.body?.cancel?.(); } catch { /* nothing to read */ }
        if (!response?.ok) throw new Error('webhook status');
      })
      .catch(() => {
        const at = now();
        if (at - hook.lastError >= WEBHOOK_ERROR_LOG_GAP_MS) {
          hook.lastError = at;
          say('warn', '[chat-check] the moderator alert webhook failed');
        }
      })
      .finally(() => timers.clear(handle));
  }

  function webhookUrgent() {
    const at = now();
    if (at - hook.lastUrgent < WEBHOOK_URGENT_GAP_MS) return;
    hook.lastUrgent = at;
    postWebhook(CHAT_CHECK_WEBHOOK.urgent);
  }

  // ---- One check (5.5) ------------------------------------------------------------------------------------

  function keysOf(user) {
    try {
      const keys = senderKeys(user);
      return Array.isArray(keys) ? keys.filter((key) => typeof key === 'string' && key) : [];
    } catch {
      return [];
    }
  }

  // Who the daily limits count: an account by its ledger row; a guest by its device key, or by its address at the
  // guest rate when it sent none; and a guest's network by its address.
  function identityOf(user) {
    if (user?.profileId) return { profileId: String(user.profileId), networkKey: null };
    const ip = typeof user?.ip === 'string' && user.ip ? user.ip : null;
    return {
      profileId: null,
      guestKey: user?.deviceKey ? hash(`chat-check:dev:${user.deviceKey}`) : hash(`chat-check:ip:${ip || 'unknown'}`),
      networkKey: ip ? hash(`chat-check:ip:${ip}`) : null,
    };
  }

  function acquire(senderKey, roomKey, ipKey, senderCap) {
    const n = (map, key) => (key ? map.get(key) || 0 : 0);
    if (flight.site >= CHAT_CHECK_IN_FLIGHT.site || n(flight.sender, senderKey) >= senderCap
      || n(flight.room, roomKey) >= CHAT_CHECK_IN_FLIGHT.room || n(flight.ip, ipKey) >= CHAT_CHECK_IN_FLIGHT.ip) return null;
    const move = (map, key, by) => {
      if (!key) return;
      const value = (map.get(key) || 0) + by;
      if (value > 0) map.set(key, value);
      else map.delete(key);
    };
    move(flight.sender, senderKey, 1);
    move(flight.room, roomKey, 1);
    move(flight.ip, ipKey, 1);
    flight.site += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      move(flight.sender, senderKey, -1);
      move(flight.room, roomKey, -1);
      move(flight.ip, ipKey, -1);
      flight.site -= 1;
    };
  }

  function noteRoomCheck(room) {
    const code = typeof room?.code === 'string' ? room.code : null;
    if (!code) return;
    const at = now();
    let list = roomChecks.get(code);
    if (!list) {
      if (roomChecks.size >= ROOMS_TRACKED) {
        for (const [key, times] of roomChecks) if (!times.length || at - times[times.length - 1] > HOUR) roomChecks.delete(key);
        while (roomChecks.size >= ROOMS_TRACKED) roomChecks.delete(roomChecks.keys().next().value);
      }
      list = [];
      roomChecks.set(code, list);
    }
    list.push(at);
    while (list.length && (at - list[0] > HOUR || list.length > ROOM_RING)) list.shift();
  }

  // What the model reads of this room now (4.6): letters, host flags, the room kind; no names or ids.
  function inputFor(room, user, text, publicRoom) {
    const owners = [room?.ownerProfileId, ...(Array.isArray(room?.coHosts) ? room.coHosts : [])].filter(Boolean);
    const hostKeys = new Set(owners.map((id) => chatAuthorKey(id)));
    const people = room?.users instanceof Map ? room.users : null;
    const authorHost = (entry) => {
      const live = people?.get(entry?.user?.id);
      if (live) return Boolean(isHost(room, live));
      if (entry?.k && hostKeys.has(entry.k)) return true;
      return Boolean(!room?.ownerProfileId && room?.hostUserId && entry?.user?.id === room.hostUserId);
    };
    let senderHost = false;
    try { senderHost = Boolean(isHost(room, user)); } catch { senderHost = false; }
    return buildChatCheckInput({
      chat: room?.chat, text, now: now(), publicRoom,
      senderKey: user?.profileId ? `k:${chatAuthorKey(user.profileId)}` : `u:${user?.id}`,
      senderHost, authorHost,
    });
  }

  function hedgeMs() {
    if (latencies.length < CHAT_CHECK_HEDGE.samples) return CHAT_CHECK_HEDGE.firstMs;
    return clamp(percentile(latencies.map((l) => l.ms), 0.9), CHAT_CHECK_HEDGE.minMs, CHAT_CHECK_HEDGE.maxMs);
  }

  function recordLatency(ms, provider, reasoning) {
    latencies.push({ ms, provider: provider || 'unknown', reasoning: Number.isSafeInteger(reasoning) ? reasoning : null });
    if (latencies.length > LATENCIES_KEPT) latencies.shift();
  }

  const isVerdict = (value) => Boolean(value) && CHAT_CHECK_VERDICTS.includes(value.verdict) && CHAT_CHECK_CATEGORIES.includes(value.category);

  // The calls of one check (5.5 step 7). The primary model first; one call to the fallback model after an error
  // status before 1,950 ms; one hedge (the same model, the provider order reversed) when nothing answered by the
  // hedge time. Each call has its own reservation. The first valid verdict wins; the other calls are left to
  // finish and are charged their real cost, and whatever still runs at the 3 s deadline is aborted and charged
  // its whole reservation. Resolves { verdict, kind } | { unclear } | { error, errors }, with `ms` and `cost`.
  function runCalls(input, firstReservation, { hedge = true, fallback = true } = {}) {
    const startedAt = now();
    const deadline = new AbortController();
    const { signal } = deadline;
    controllers.add(deadline);
    if (stopped) deadline.abort();
    const order = settings.providerOrder;
    return new Promise((resolve) => {
      let done = false;
      let live = 0;
      let primaryRunning = false;
      let fallbackTried = false;
      let unclear = null;
      let cost = 0;
      const errors = [];
      let hedgeTimer = null;
      let deadlineTimer = null;
      const settleTimers = () => {
        if (live !== 0) return;
        if (deadlineTimer) timers.clear(deadlineTimer);
        deadlineTimer = null;
        controllers.delete(deadline);
      };
      const finish = (out) => {
        if (done) return;
        done = true;
        if (hedgeTimer) timers.clear(hedgeTimer);
        hedgeTimer = null;
        settleTimers();
        resolve({ ...out, ms: now() - startedAt, cost });
      };
      const idle = () => {
        if (!done && live === 0) finish(unclear ? { unclear } : { error: errors[errors.length - 1] || null, errors });
      };
      deadlineTimer = timers.set(() => {
        deadlineTimer = null;
        deadline.abort();
        const timeout = Object.assign(new Error('timeout'), { code: 'provider_unavailable', timeout: true });
        finish({ error: timeout, errors: [...errors, timeout] });
      }, CHAT_CHECK_DEADLINE_MS);

      const launch = (model, providers, kind, reservation) => {
        live += 1;
        if (kind === 'primary') primaryRunning = true;
        let charged = false;
        const onUsage = (value) => {
          if (charged) return;
          charged = true;
          cost += chargeCall(reservation, value);
        };
        let call;
        try {
          call = Promise.resolve(checkImpl(input, {
            apiKey: settings.apiKey, model, order: providers, fetchImpl: fetchImpl || globalThis.fetch, signal, onUsage,
          }));
        } catch (error) {
          call = Promise.reject(error);
        }
        const ended = () => {
          live -= 1;
          if (kind === 'primary') primaryRunning = false;
          onUsage(null); // a call that never reported its cost is charged its whole reservation
        };
        call.then((value) => {
          ended();
          if (isVerdict(value)) finish({ verdict: { ...value, model: value.model || model }, kind });
          else {
            unclear = unclear || { truncated: false };
            idle();
          }
          settleTimers();
        }, (error) => {
          ended();
          if (error?.code === 'unclear') unclear = { truncated: Boolean(unclear?.truncated || error.truncated === true) };
          else errors.push(error);
          if (!done && !stopped && kind === 'primary' && fallback && !fallbackTried
            && chatCheckWantsFallback(error, now() - startedAt, { model: settings.model, fallbackModel: settings.fallbackModel })) {
            fallbackTried = true;
            const next = ledger().begin();
            if (next.reservation) {
              launch(settings.fallbackModel, order, 'fallback', next.reservation);
              return;
            }
          }
          idle();
          settleTimers();
        });
      };

      launch(settings.model, order, 'primary', firstReservation);
      if (hedge) {
        hedgeTimer = timers.set(() => {
          hedgeTimer = null;
          if (done || stopped || !primaryRunning || flight.site >= CHAT_CHECK_HEDGE.maxSiteInFlight) return;
          const u = ledger().usage();
          if (u.cap > 0 && u.spent >= CHAT_CHECK_HEDGE.maxSpentShare * u.cap) return;
          const next = ledger().begin();
          if (!next.reservation) return;
          count('hedged');
          launch(settings.model, [...order].reverse(), 'hedge', next.reservation);
        }, hedgeMs());
      }
    });
  }

  async function checkOnce(room, user, text, info = {}) {
    if (stopped) return { givenBack: 'resting' };
    const st = state();
    // The pipeline asks only in the `checked` state; a state that changed meanwhile sends the line to the strict
    // filters, which is where it would have gone a moment later.
    if (st.mode !== 'checked') return { fallback: st.mode === 'filters' ? st.reason : 'not_configured' };
    const keys = keysOf(user);
    // 1. A cool-off that began while the line was at the gate (pipeline step 4 caught the earlier ones).
    if (coolOffs?.coolingOff(keys)) return { refused: 'cooling_off' };
    // 2 and 3. The sender's and the network's daily limits: a pause, never the strict filters (D26).
    const who = identityOf(user);
    if (who.profileId) {
      if (ledger().senderChecks(who.profileId) >= settings.dailyAccount) {
        limitHit('dailyAccount');
        return { refused: 'daily_limit' };
      }
    } else {
      if (guests.get(who.guestKey) >= settings.dailyGuest) {
        limitHit('dailyGuest');
        return { refused: 'daily_limit' };
      }
      if (who.networkKey && networks.get(who.networkKey) >= settings.dailyIp) {
        limitHit('networkLimited');
        return { refused: 'network_limit' };
      }
    }
    // 4. In flight: per sender 3 (4 in a live Draw & Guess round), per room 12, per address 24, site 64.
    let live = false;
    if (typeof info.liveRound === 'boolean') live = info.liveRound;
    else {
      try { live = Boolean(liveRound(room)); } catch { live = false; }
    }
    const release = acquire(keys[0] || `sock:${user?.id}`, `room:${room?.code ?? '?'}`, user?.ip ? `ip:${user.ip}` : null,
      live ? CHAT_IN_FLIGHT_ROUND : CHAT_IN_FLIGHT);
    if (!release) {
      limitHit('busy');
      count('givenBack');
      return { givenBack: 'busy' };
    }
    try {
      // 5. Reserve. A month or a day that cannot fit it sends this line, and the site, to the strict filters.
      const first = ledger().begin();
      if (!first.reservation) {
        state();
        return { fallback: first.error === 'month_limit' ? 'budget' : first.error === 'day_limit' ? 'day_share' : 'ledger' };
      }
      count('checks');
      if (who.profileId) ledger().noteSender(who.profileId);
      else {
        guests.add(who.guestKey);
        if (who.networkKey) networks.add(who.networkKey);
      }
      noteRoomCheck(room);
      // 6 to 8. The input, the calls, the charge.
      const publicRoom = typeof info.publicRoom === 'boolean' ? info.publicRoom : chatCheckRoomKind(room) === 'public';
      const out = await runCalls(inputFor(room, user, text, publicRoom), first.reservation);
      // 9. The outcome.
      if (stopped) return { givenBack: 'resting' };
      if (out.verdict) {
        const v = out.verdict;
        noteSuccess();
        recordLatency(out.ms, v.provider, v.reasoningTokens);
        remember(v.verdict);
        if (v.verdict === 'ok') count('ok');
        else if (v.verdict === 'report') count('reported');
        else {
          count('refused');
          if (who.profileId) ledger().noteSender(who.profileId, { checked: false, refused: true });
        }
        if (v.declined) count('declined');
        return { verdict: v.verdict, category: v.category, model: v.model, provider: v.provider ?? null, ...(v.declined ? { declined: true } : {}) };
      }
      if (out.unclear) {
        // Content-driven: handed back, never sent to the strict filters, and never counted by the breaker (D5).
        count('unclear');
        count('givenBack');
        if (out.unclear.truncated) count('truncated');
        remember('unclear');
        return { givenBack: 'unclear' };
      }
      count('failed');
      count('givenBack');
      remember('failed');
      noteFailure(out.errors || [out.error]);
      return { givenBack: 'unchecked' };
    } finally {
      release();
    }
  }

  // check(room, user, text, { publicRoom, liveRound }) -> one of
  //   { verdict: 'ok' | 'report' | 'refuse', category, model, provider, declined? }
  //   { givenBack: 'unchecked' | 'unclear' | 'busy' | 'resting' }
  //   { refused: 'cooling_off' | 'daily_limit' | 'network_limit' }
  //   { fallback: <strict-filter reason> }
  // Never throws.
  function check(room, user, text, info = {}) {
    const promise = checkOnce(room, user, text, info).catch((error) => {
      say('warn', `[chat-check] check failed: ${String(error?.message || error).slice(0, 120)}`);
      return { givenBack: stopped ? 'resting' : 'unchecked' };
    });
    activeChecks.add(promise);
    promise.finally(() => activeChecks.delete(promise));
    return promise;
  }

  // ---- Reports, host alerts, glass-room events (5.7) ------------------------------------------------------

  const withAuthor = (ctx, line) => ({ ...line, ...(ctx?.k ? { k: ctx.k } : {}) });
  const lineFor = (ctx, text) => (refusedLine ? refusedLine(ctx, text) : withAuthor(ctx, reports.refusedLine(ctx, text)));

  // The third signal from one sender in one room in a day files one signals report (the gate's flags count too:
  // the same rate key as server.js's roomChatSignal).
  function signal(ctx, what, refusedText) {
    reports.remember(ctx, refusedText);
    if (!rateOk(`chat-soft:${ctx.pid}:${ctx.room}`, 2, DAY)) {
      reports.report(ctx, 'signals', [what], false, reports.refusedLines(ctx).map((line) => withAuthor(ctx, line)));
    }
  }

  function contextFor(msg, verdict, category, model) {
    if (!reports || typeof reportCtx !== 'function') return null;
    try { return reportCtx(msg, { verdict, category, model: model ?? null }); } catch { return null; }
  }

  // A line the model refused (pipeline outcome { refused, by: 'check', check, clean }). Refused personal
  // information is never stored (D15): no text in the report, the event or anywhere else.
  function noteRefused(msg, outcome) {
    if (outcome?.by !== 'check' || !msg?.room || !msg.user) return;
    const { room, user } = msg;
    const category = CHAT_CHECK_CATEGORIES.includes(outcome.refused) ? outcome.refused : 'other';
    const check = outcome.check || {};
    try {
      const ctx = contextFor(msg, 'refuse', category, check.model);
      if (category === 'personal_info') {
        modEvent(room, user.name, null, 'refuse', category, 'check');
        if (ctx) signal(ctx, 'refused personal information', '[personal information removed]');
      } else {
        const text = typeof outcome.clean === 'string' && outcome.clean ? outcome.clean : String(msg.message ?? '');
        const urgent = CHAT_CHECK_URGENT_REFUSALS.includes(category);
        modEvent(room, user.name, text, 'refuse', category, 'check');
        if (ctx) {
          const part = check.declined ? 'declined by the checking service' : `AI check: ${category}`;
          const filed = reports.report(ctx, 'blocked', [part], urgent, [lineFor(ctx, text)], urgent);
          if (urgent && (filed === 'filed' || filed === 'held')) webhookUrgent();
        }
        if (category === 'self_harm') supportNote(msg);
      }
      // Hosts (co-hosts can be children) get a child-safe label only, never the text or the category.
      hostAlert(room, user, `Chat message stopped (${chatHostLabel(category)})`);
      if (ctx) reports.retry(ctx.key);
    } catch (error) {
      say('warn', `[chat-check] could not report a refused line: ${String(error?.message || error).slice(0, 120)}`);
    }
  }

  // A line the model delivered with a report (pipeline outcome { deliver, check: { verdict: 'report' } }).
  // The gate's own alert and flag reports stay server.js's (roomChatDelivered).
  function noteDelivered(msg, entry, outcome) {
    const check = outcome?.check;
    if (check?.verdict !== 'report' || !msg?.room || !msg.user) return;
    const { room, user } = msg;
    const category = CHAT_CHECK_CATEGORIES.includes(check.category) ? check.category : 'other';
    const urgent = CHAT_CHECK_URGENT_REPORTS.includes(category);
    try {
      const name = entry?.user?.name || user.name;
      modEvent(room, name, category === 'personal_info' ? null : (entry?.message ?? null), 'report', category, 'check');
      const ctx = contextFor(msg, 'report', category, check.model);
      if (ctx) {
        const filed = reports.report(ctx, 'alert', [`AI check: ${category}`], urgent, [], urgent);
        if (urgent && (filed === 'filed' || filed === 'held')) webhookUrgent();
      }
      hostAlert(room, user, `Chat message flagged (${chatHostLabel(category)})`);
      if (category === 'self_harm') supportNote(msg);
      if (ctx) reports.retry(ctx.key);
    } catch (error) {
      say('warn', `[chat-check] could not report a delivered line: ${String(error?.message || error).slice(0, 120)}`);
    }
  }

  // A line delivered under the strict filters (server.js, at delivery): counted for the admin card.
  function noteUnchecked() {
    count('unchecked');
  }

  // ---- Admin (4.3, 2.8) ------------------------------------------------------------------------------------

  function latencyView(list) {
    const values = list.map((l) => l.ms);
    return { p50: percentile(values, 0.5), p95: percentile(values, 0.95), p99: percentile(values, 0.99), n: values.length };
  }

  function busiestRooms() {
    const at = now();
    const rows = [];
    for (const [code, times] of roomChecks) {
      const lastHour = times.filter((ts) => at - ts <= HOUR).length;
      if (!lastHour) continue;
      const room = rooms?.get?.(code) || null;
      const kind = !room ? 'closed' : room.gameEnabled ? 'game' : chatCheckRoomKind(room);
      rows.push({ code, kind, people: room?.users instanceof Map ? room.users.size : 0, lastHour });
    }
    return rows.sort((a, b) => b.lastHour - a.lastHour).slice(0, 10);
  }

  function adminStatus() {
    const st = state();
    const u = keySet ? ledger().usage() : null;
    const totals = u ? u.totals : { ...memoryTotals };
    const day = u ? u.day : { date: dayOf(now()), spent: 0, share: 0, tripped: false };
    const cap = settings.capMicroUsd;
    const p = u ? projection(u) : { micro: 0, runsOutOn: null };
    const byProvider = {};
    for (const entry of latencies) (byProvider[entry.provider] ||= []).push(entry);
    const reasoning = latencies.filter((l) => l.reasoning !== null).map((l) => l.reasoning);
    const providers = {};
    for (const entry of latencies.slice(-PROVIDERS_KEPT)) providers[entry.provider] = (providers[entry.provider] || 0) + 1;
    const unclearShare = outcomes.length ? outcomes.filter((o) => o === 'unclear').length / outcomes.length : 0;
    const open = breakerOpen();
    let gate = null;
    try {
      const g = gateStats();
      if (g) gate = { mode: g.mode, queue: g.queue, restarts: g.restarts, inlineReason: g.inlineReason ?? null };
    } catch {
      gate = null;
    }
    const stats = todayStats();
    return {
      state: { ...st, text: stateText(st.mode, st.reason) },
      config: {
        gate: gateOn, gateFlag: settings.gateFlag, key: keySet, enabled: settings.enabled,
        models: { primary: settings.model, fallback: settings.fallbackModel || null },
        providerOrder: [...settings.providerOrder],
        capUsd: usd(cap), reserveUsd: usd(settings.reserveMicroUsd), dayFloor: settings.dayFloor,
        limits: { account: settings.dailyAccount, guest: settings.dailyGuest, ip: settings.dailyIp },
        webhook: Boolean(settings.webhookUrl),
      },
      month: {
        month: u ? u.month : new Date(now()).toISOString().slice(0, 7),
        spent: usd(u ? u.spent : 0), cap: usd(cap), left: usd(u ? u.left : cap), held: usd(u ? u.held : 0),
        checksLeft: u ? checksLeft(u) : 0,
        ...totals,
      },
      today: { ...stats.totals },
      day: { date: day.date, spent: usd(day.spent), share: usd(day.share), tripped: day.tripped === true },
      days: u ? Object.fromEntries(Object.entries(u.days).map(([key, row]) => [key, { spent: usd(row.spent), checks: row.checks }])) : {},
      alerts: { 50: u?.alerts[50] || null, 80: u?.alerts[80] || null, 100: u?.alerts[100] || null },
      projected: { usd: usd(p.micro), runsOutOn: p.runsOutOn },
      fallbackAlert: fallbackAlert ? { reason: fallbackAlert.reason, since: fallbackAlert.since, text: stateText('filters', fallbackAlert.reason) } : null,
      latency: {
        ...latencyView(latencies),
        byProvider: Object.fromEntries(Object.entries(byProvider).map(([name, list]) => [name, latencyView(list)])),
      },
      reasoningTokens: { mean: reasoning.length ? Math.round(reasoning.reduce((a, b) => a + b, 0) / reasoning.length) : null, n: reasoning.length },
      recentProviders: providers,
      unclearWarning: outcomes.length >= 50 && unclearShare > UNCLEAR_WARNING_SHARE,
      breaker: { open, reason: open ? breaker.reason : null, until: open ? breaker.openUntil : null, costGuard },
      limits: { ...stats.limits },
      inFlight: flight.site,
      rooms: busiestRooms(),
      gate,
      coolOffs: coolOffs?.stats?.() ?? null,
      ledger: u ? { broken: u.broken } : null,
      previous: u?.previous ? { month: u.previous.month, spent: usd(u.previous.spent) } : null,
    };
  }

  // `Try one check` (4.3): one check of a fixed sentence, reserved and charged like any check, 6 an hour. It
  // runs while the breaker is open, so the owner can see whether the provider is back.
  async function tryOnce() {
    if (!keySet) return { status: 409, body: { error: 'not_configured' } };
    if (!settings.enabled) return { status: 409, body: { error: 'switched_off' } };
    if (stopped) return { status: 503, body: { error: 'server_restarting' } };
    if (costGuard) return { status: 409, body: { error: 'cost_guard' } };
    if (!rateOk('chat-check-try', CHAT_CHECK_TRY_PER_HOUR, HOUR)) return { status: 429, body: { error: 'slow_down' } };
    const first = ledger().begin();
    if (!first.reservation) {
      return { status: 409, body: { error: first.error === 'month_limit' ? 'budget' : first.error === 'day_limit' ? 'day_share' : 'ledger' } };
    }
    count('checks');
    const input = buildChatCheckInput({ chat: [], text: CHAT_CHECK_TRY_SENTENCE, now: now(), publicRoom: true, senderKey: 'try' });
    const out = await runCalls(input, first.reservation, { hedge: false, fallback: false });
    const costUsd = usd(out.cost);
    if (out.verdict) {
      const v = out.verdict;
      recordLatency(out.ms, v.provider, v.reasoningTokens);
      count(v.verdict === 'ok' ? 'ok' : v.verdict === 'report' ? 'reported' : 'refused');
      if (v.declined) count('declined');
      return { status: 200, body: { verdict: v.verdict, category: v.category, ms: out.ms, costUsd, provider: v.provider ?? null, model: v.model } };
    }
    if (out.unclear) {
      count('unclear');
      if (out.unclear.truncated) count('truncated');
      return { status: 502, body: { error: 'unclear', truncated: Boolean(out.unclear.truncated), ms: out.ms, costUsd } };
    }
    count('failed');
    const error = out.error || {};
    return { status: 502, body: { error: 'check_failed', status: Number.isInteger(error.httpStatus) ? error.httpStatus : null, timeout: error.timeout === true, ms: out.ms, costUsd } };
  }

  function registerRoutes(app) {
    const privateHeaders = (res) => res.set('Cache-Control', 'private, no-store');
    app.get('/api/admin/chat-check', (req, res) => {
      if (!adminGuard(req, res)) return undefined;
      privateHeaders(res);
      try {
        return res.json(adminStatus());
      } catch {
        return res.status(503).json({ error: 'unavailable' });
      }
    });
    app.post('/api/admin/chat-check/try', async (req, res) => {
      if (!adminGuard(req, res)) return undefined;
      privateHeaders(res);
      try {
        const out = await tryOnce();
        return res.status(out.status).json(out.body);
      } catch {
        return res.status(503).json({ error: 'unavailable' });
      }
    });
    // A moderator lifts a sender's cool-off by the key a report shows (pb:, dev: or ip:).
    app.post('/api/admin/chat-check/cooloff/lift', (req, res) => {
      if (!adminGuard(req, res)) return undefined;
      privateHeaders(res);
      const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
      if (!SENDER_KEY.test(key)) return res.status(400).json({ error: 'invalid_key' });
      if (!coolOffs) return res.status(503).json({ error: 'unavailable' });
      return res.json({ ok: true, lifted: Boolean(coolOffs.lift(key)) });
    });
  }

  // The boot lines (spec 9), or none in `legacy`. `gateMode` is the gate pool's mode.
  function bootLines(gateMode = 'worker') {
    if (!gateOn) return [];
    const forced = keySet && !settings.gateFlag ? ' (the gate runs because the AI check needs it)' : '';
    const head = `[chat-check] gate on (${gateMode})`;
    let line;
    if (!keySet) line = `${head}; AI check off: no dedicated key (strict filters)`;
    else if (!settings.enabled) line = `${head}; AI check off: switched off in the server settings (strict filters)${forced}`;
    else {
      line = `${head}; AI check on (${settings.model}, fallback ${settings.fallbackModel || 'none'}, providers ${settings.providerOrder.join(',')}); `
        + `${money(settings.capMicroUsd)} a month${forced}`;
    }
    const lines = [line];
    if (keySet && [settings.model, settings.fallbackModel].some((model) => chatCheckModelFamily(model) === 'google')) {
      lines.push('[chat-check] warning: google/ models run only on Safety Retention endpoints (a flagged message may be kept for up to 90 days)');
    }
    return lines;
  }

  // ---- Shutdown and erasure (5.8) ---------------------------------------------------------------------------

  // Called from shutdown() before the sockets close, and awaited: aborts every call (charged whole), hands back
  // every held message (`resting`), lets the pipeline release them to their senders, and flushes the ledger.
  function stop() {
    if (stopPromise) return stopPromise;
    stopped = true;
    for (const controller of controllers) controller.abort();
    controllers.clear();
    if (sweepTimer) timers.clear(sweepTimer);
    sweepTimer = null;
    if (breaker.timer) timers.clear(breaker.timer);
    breaker.timer = null;
    const pending = [...activeChecks];
    stopPromise = (async () => {
      if (pending.length) {
        let handle = null;
        await Promise.race([
          Promise.allSettled(pending),
          new Promise((resolve) => { handle = timers.set(resolve, STOP_WAIT_MS); }),
        ]);
        if (handle) timers.clear(handle);
      }
      await new Promise((resolve) => { setImmediate(resolve); }); // the pipeline's release runs in between
      try {
        ledgerStore?.stop();
      } catch {
        // The next start charges whatever the file still holds.
      }
    })();
    return stopPromise;
  }

  // Account erasure: the ledger row (throws 503 storage_failed when it may remain) and the account's cool-offs.
  function scrub(profileId) {
    if (!profileId) return;
    ledger().scrub(String(profileId));
    try { coolOffs?.scrub(keysOf({ profileId })); } catch { /* memory only; a restart clears it */ }
  }

  return {
    gateOn,
    keySet,
    settings: Object.freeze({
      gateFlag: settings.gateFlag, enabled: settings.enabled, key: keySet, model: settings.model,
      fallbackModel: settings.fallbackModel, providerOrder: [...settings.providerOrder], capMicroUsd: settings.capMicroUsd,
      reserveMicroUsd: settings.reserveMicroUsd, dayFloor: settings.dayFloor, dailyAccount: settings.dailyAccount,
      dailyGuest: settings.dailyGuest, dailyIp: settings.dailyIp, webhook: Boolean(settings.webhookUrl),
    }),
    state,
    refreshState: state,
    check,
    noteRefused,
    noteDelivered,
    noteUnchecked,
    noteUrgentReport: webhookUrgent,
    adminStatus,
    tryOnce,
    registerRoutes,
    bootLines,
    stop,
    scrub,
  };
}
