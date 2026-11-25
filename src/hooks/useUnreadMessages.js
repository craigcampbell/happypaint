// Friend messages (Connect): the unread count for the site navigation.
//
// One poller per page, shared by every mounted user of the hook (module state
// only: no localStorage, sessionStorage or IndexedDB). It asks
// GET /api/messages/unread every 60 s while the tab is visible, on window
// focus and on mount, skipping a call when the last answer is younger than
// 15 s. A 429, a network error or a 5xx other than the two named below doubles
// the interval up to 5 minutes; success resets it. A 401, 403, 404, or a 503
// that says accounts_unconfigured or messages_disabled stops it until the page
// is reloaded or the session token changes (a deploy answers
// 503 server_restarting, which must only back off).
//
// Without accounts in this build, or without a session, it returns the "off"
// value and never fetches.
import { useEffect, useState } from "react";
import { isCloudConfigured } from "../utils/auth";

const OFF = Object.freeze({ enabled: false, off: false, count: 0 });
const BASE_MS = 60_000;
const MAX_MS = 300_000;
const FRESH_MS = 15_000;

let cache = { token: "", at: 0, value: OFF };
let stopped = false;
let delay = BASE_MS;
let lastTry = 0;
let timer = 0;
let inflight = null;
const listeners = new Set();

function publish(token, value) {
  cache = { token, at: Date.now(), value };
  for (const listener of listeners) listener(token, value);
}

function adoptToken(token) {
  if (cache.token === token) return;
  // A new session: forget the old answer and any stop.
  inflight?.abort();
  inflight = null;
  cache = { token, at: 0, value: OFF };
  stopped = false;
  delay = BASE_MS;
  lastTry = 0;
}

async function poll(force = false) {
  const token = cache.token;
  if (!token || stopped || inflight) return;
  if (typeof document !== "undefined" && document.hidden) return;
  const now = Date.now();
  if (!force && (now - cache.at < FRESH_MS || now - lastTry < FRESH_MS)) return;
  lastTry = now;
  const controller = new AbortController();
  inflight = controller;
  try {
    const response = await fetch("/api/messages/unread", {
      cache: "no-store", signal: controller.signal, headers: { Authorization: "Bearer " + token },
    });
    const data = await response.json().catch(() => null);
    if (controller.signal.aborted || cache.token !== token) return;
    if (response.ok && data && data.enabled === true) {
      delay = BASE_MS;
      const off = data.off === true;
      publish(token, { enabled: true, off, count: off ? 0 : Math.max(0, Number(data.unread) || 0) });
      return;
    }
    const code = data?.error;
    if ([401, 403, 404].includes(response.status) || (response.status === 503 && (code === "accounts_unconfigured" || code === "messages_disabled"))
        || (response.ok && data?.enabled === false)) {
      stopped = true;
      publish(token, OFF);
      return;
    }
    delay = Math.min(delay * 2, MAX_MS);
  } catch {
    if (controller.signal.aborted) return;
    delay = Math.min(delay * 2, MAX_MS);
  } finally {
    if (inflight === controller) inflight = null;
  }
}

function schedule() {
  window.clearTimeout(timer);
  if (!listeners.size || stopped) return;
  timer = window.setTimeout(async () => {
    await poll(true);
    schedule();
  }, delay);
}

const onFocus = () => { poll(false); };

function attach() {
  window.addEventListener("focus", onFocus);
}
function detach() {
  window.removeEventListener("focus", onFocus);
  window.clearTimeout(timer);
  timer = 0;
}

// MessagesPage pushes a fresh { enabled, off, count } after its own reads, so
// the badge updates without waiting for the next poll.
export function publishUnread(token, value) {
  if (!isCloudConfigured || !token || !value) return;
  adoptToken(token);
  if (stopped) return;
  const enabled = value.enabled === true;
  const off = enabled && value.off === true;
  publish(token, enabled ? { enabled: true, off, count: off ? 0 : Math.max(0, Number(value.count) || 0) } : OFF);
}

export function useUnreadMessages(session) {
  const token = isCloudConfigured ? session?.access_token || "" : "";
  const [state, setState] = useState(() => (token && cache.token === token ? cache.value : OFF));

  useEffect(() => {
    if (!token) return undefined;
    adoptToken(token);
    setState(cache.value);
    const listener = (from, value) => { if (from === token) setState(value); };
    listeners.add(listener);
    if (listeners.size === 1) attach();
    poll(false).then(schedule);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) detach();
    };
  }, [token]);

  return token ? state : OFF;
}
