// The account inbox (chat spec D23, 5.12): the unread count for the site navigation, My studio and the studio's
// notifications panel.
//
// One poller per page, shared by every mounted user of the hook (module state only: no localStorage,
// sessionStorage or IndexedDB). It asks GET /api/inbox/unread on mount, on window focus and, while a mounted user
// wants polling and the tab is visible, every 60 s, skipping a call when the last answer is younger than 15 s. Its
// count already includes incoming friend requests and unread friend messages, so a page that shows it never runs
// useUnreadMessages at the same time: callers pass that hook a null session until this one answers "off".
//
// A 429, a network error or a 5xx other than the ones below doubles the interval up to 5 minutes. A 401, 403, 404,
// or a 503 that says inbox_disabled or accounts_unconfigured turns it "off" until the page is reloaded or the
// session token changes.
//
// state: "pending" (the first answer for this session is on its way), "on" or "off". Without accounts in this
// build, or without a session, it is "off" and never fetches.
import { useEffect, useState } from "react";
import { isCloudConfigured } from "../utils/auth";

const OFF = Object.freeze({ state: "off", count: 0 });
const PENDING = Object.freeze({ state: "pending", count: 0 });
const BASE_MS = 60_000;
const MAX_MS = 300_000;
const FRESH_MS = 15_000;

let cache = { token: "", at: 0, value: PENDING };
let stopped = false;
let delay = BASE_MS;
let lastTry = 0;
let timer = 0;
let inflight = null;
const listeners = new Map(); // listener -> wants polling

function publish(token, value) {
  cache = { token, at: Date.now(), value };
  for (const listener of listeners.keys()) listener(token, value);
}

function adoptToken(token) {
  if (cache.token === token) return;
  inflight?.abort();
  inflight = null;
  cache = { token, at: 0, value: PENDING };
  stopped = false;
  delay = BASE_MS;
  lastTry = 0;
}

async function poll(force = false) {
  const token = cache.token;
  if (!token || stopped || inflight) return;
  if (!force && typeof document !== "undefined" && document.hidden) return;
  const now = Date.now();
  if (!force && (now - cache.at < FRESH_MS || now - lastTry < FRESH_MS)) return;
  lastTry = now;
  const controller = new AbortController();
  inflight = controller;
  try {
    const response = await fetch("/api/inbox/unread", {
      cache: "no-store", signal: controller.signal, headers: { Authorization: "Bearer " + token },
    });
    const data = await response.json().catch(() => null);
    if (controller.signal.aborted || cache.token !== token) return;
    if (response.ok && data && data.enabled === true) {
      delay = BASE_MS;
      publish(token, { state: "on", count: Math.max(0, Number(data.unread) || 0) });
      return;
    }
    const code = data?.error;
    if ([401, 403, 404].includes(response.status) || (response.status === 503 && (code === "inbox_disabled" || code === "accounts_unconfigured"))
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

const wantsPolling = () => [...listeners.values()].some(Boolean);

function schedule() {
  window.clearTimeout(timer);
  timer = 0;
  if (!listeners.size || stopped || !wantsPolling()) return;
  timer = window.setTimeout(async () => {
    await poll(true);
    schedule();
  }, delay);
}

const onFocus = () => { poll(false); };

// The studio calls this on an `inbox_hint` frame; the inbox page after its own reads and writes.
export function refreshInboxCount() {
  if (!cache.token || stopped) return;
  poll(true);
}

// The inbox page pushes the count it just read, so the badge updates without waiting for the next poll.
export function publishInboxCount(token, count) {
  if (!isCloudConfigured || !token || stopped) return;
  adoptToken(token);
  publish(token, { state: "on", count: Math.max(0, Number(count) || 0) });
}

// `poll: false` asks once per session (and on focus and refreshInboxCount) without the 60 s interval: the studio
// learns of new items from the room socket's inbox_hint instead.
export function useInboxCount(session, { poll: polling = true } = {}) {
  const token = isCloudConfigured ? session?.access_token || "" : "";
  // The state remembers the token it belongs to: on the render where a session arrives (or changes), the last state
  // is another token's ("off" while signed out), and passing it on would let the caller start useUnreadMessages for
  // one request before this hook says "pending" (chat focus round 2, N5).
  const [held, setHeld] = useState(() => ({ token, value: token && cache.token === token ? cache.value : token ? PENDING : OFF }));

  useEffect(() => {
    if (!token) return undefined;
    adoptToken(token);
    setHeld({ token, value: cache.value });
    const listener = (from, value) => { if (from === token) setHeld({ token, value }); };
    listeners.set(listener, polling);
    if (listeners.size === 1) window.addEventListener("focus", onFocus);
    poll(!cache.at).then(schedule); // the first answer for a session is asked at once, even in a hidden tab
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        window.removeEventListener("focus", onFocus);
        window.clearTimeout(timer);
        timer = 0;
      }
    };
  }, [token, polling]);

  if (!token) return OFF;
  if (held.token === token) return held.value;
  return cache.token === token ? cache.value : PENDING;
}

// The one fetch helper for /api/inbox (the inbox page and the invite sheet). On a non-2xx answer it throws an Error
// with `.status` and `.code` (the server's `error`); a network failure throws the browser's TypeError unchanged.
export async function inboxApi(token, path = "", { method = "GET", body, signal } = {}) {
  const response = await fetch("/api/inbox" + path, {
    method, signal, cache: "no-store",
    headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data || typeof data !== "object") {
    const error = new Error("The inbox couldn’t connect. Check your connection and try again.");
    error.status = response.status;
    error.code = data?.error;
    throw error;
  }
  return data;
}
