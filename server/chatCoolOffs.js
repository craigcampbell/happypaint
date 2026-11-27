// Site-wide chat cool-offs (chat spec D18, 5.7). A sender who keeps getting refused, or who sends one clearly harmful
// message, has their chat paused for a while in every room, so a guest refused in one public room cannot hop to the
// next and keep going. Memory only: a restart lifts every cool-off (a moderator block is the durable tool), and only
// a moderator (lift) or time ends one early.
//
// Keys are sender keys, the same strings the site block list uses: `pb:<profileId>` for an account, `dev:<deviceKey>`
// for a guest's device, and `ip:<address>` only as the last resort for a guest that sent no device key. A sender may
// have more than one key (an account on a device); a cool-off on any of them pauses that sender, and a new cool-off is
// put on all of them.
//
// The rules:
//   - three refusals within 10 minutes pause chat for 10 minutes. The gate's refusals (`language`,
//     `contact_details`) count here in every state, and so does every refusal by the model;
//   - one refusal by the model for `sexual`, `grooming`, `threat` or `hate` pauses chat for 30 minutes;
//   - a gate worker hang (server/chatGate.js onHang) pauses that sender for 10 minutes (start()).
//
// Pure apart from the injected clock; at most `max` keys of each kind are kept (expired entries go first).

export const CHAT_COOL_OFF_MS = 10 * 60_000;
export const CHAT_COOL_OFF_LONG_MS = 30 * 60_000;
export const CHAT_COOL_OFF_WINDOW_MS = 10 * 60_000;
export const CHAT_COOL_OFF_REFUSALS = 3;
// The model's categories that pause chat for 30 minutes on the first refusal. Gate refusals never start this rule.
export const CHAT_COOL_OFF_LONG_CATEGORIES = Object.freeze(['sexual', 'grooming', 'threat', 'hate']);
export const CHAT_COOL_OFF_MAX = 5000;
// The gate's refusals that count toward the three-in-ten-minutes rule.
export const CHAT_GATE_REFUSALS = Object.freeze(['language', 'contact_details']);

const validKey = (key) => typeof key === 'string' && /^(pb|dev|ip):./.test(key);
const keysOf = (keys) => [...new Set((Array.isArray(keys) ? keys : [keys]).filter(validKey))];

export function createChatCoolOffs({ now = Date.now, max = CHAT_COOL_OFF_MAX } = {}) {
  const until = new Map(); // key -> epoch ms the pause ends
  const refusals = new Map(); // key -> refusal times inside the window
  const counts = { started: 0, long: 0, hangs: 0, lifted: 0 };

  // Room for one more key: expired pauses and stale refusal lists go first, then the oldest.
  function makeRoom(map, isLive) {
    if (map.size < max) return;
    for (const [key, value] of map) if (!isLive(value)) map.delete(key);
    while (map.size >= max) map.delete(map.keys().next().value);
  }

  // The latest end of a pause on any of these keys, or 0 when none is running.
  function coolingOff(keys) {
    const t = now();
    let end = 0;
    for (const key of keysOf(keys)) {
      const at = until.get(key) || 0;
      if (at > t) end = Math.max(end, at);
      else if (at) until.delete(key);
    }
    return end;
  }

  // Pauses these keys for `ms` (never shortening a longer pause already running); returns when it ends.
  function start(keys, ms, why = 'refusals') {
    const list = keysOf(keys);
    if (!list.length || !(ms > 0)) return 0;
    const t = now();
    const end = t + ms;
    let latest = end;
    for (const key of list) {
      const at = Math.max(until.get(key) || 0, end);
      latest = Math.max(latest, at);
      until.delete(key);
      makeRoom(until, (value) => value > t);
      until.set(key, at);
      refusals.delete(key); // a fresh count after the pause
    }
    counts.started += 1;
    if (why === 'long') counts.long += 1;
    if (why === 'hang') counts.hangs += 1;
    return latest;
  }

  // One refusal for these keys. Returns { until, ms } when it started a pause, else null.
  function noteRefusal(keys, category) {
    const list = keysOf(keys);
    if (!list.length) return null;
    if (CHAT_COOL_OFF_LONG_CATEGORIES.includes(category)) {
      return { until: start(list, CHAT_COOL_OFF_LONG_MS, 'long'), ms: CHAT_COOL_OFF_LONG_MS };
    }
    const t = now();
    let reached = false;
    for (const key of list) {
      const recent = [...(refusals.get(key) || []).filter((ts) => t - ts < CHAT_COOL_OFF_WINDOW_MS), t];
      refusals.delete(key);
      makeRoom(refusals, (times) => times.some((ts) => t - ts < CHAT_COOL_OFF_WINDOW_MS));
      refusals.set(key, recent);
      if (recent.length >= CHAT_COOL_OFF_REFUSALS) reached = true;
    }
    return reached ? { until: start(list, CHAT_COOL_OFF_MS), ms: CHAT_COOL_OFF_MS } : null;
  }

  // A moderator lifts one key's pause (and its refusal count). True when a pause was running.
  function lift(key) {
    if (!validKey(key)) return false;
    const was = (until.get(key) || 0) > now();
    until.delete(key);
    refusals.delete(key);
    if (was) counts.lifted += 1;
    return was;
  }

  // Account deletion (or any erasure): forget these keys entirely.
  function scrub(keys) {
    let removed = 0;
    for (const key of keysOf(keys)) {
      if (until.delete(key)) removed += 1;
      if (refusals.delete(key)) removed += 1;
    }
    return removed;
  }

  function stats() {
    const t = now();
    let active = 0;
    for (const at of until.values()) if (at > t) active += 1;
    return { active, tracked: refusals.size, ...counts };
  }

  return { coolingOff, start, noteRefusal, lift, scrub, stats };
}
