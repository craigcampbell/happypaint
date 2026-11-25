// "Buddy the bot", the Jam Pass paint buddy, as the studio sees it.
//
// Only the paying owner of a private room ever talks to the buddy routes
// (`wanted`, computed by the studio). Everyone else, in every other room, makes
// no request at all: the hook only turns the room's `buddy_state` frames into
// a toast. The server owns everything; the hook keeps the last status, the
// owner's own request in flight and what the room says is being drawn.
//
// Nothing is stored in the browser. App.jsx fills `apiRef.current` on every
// render ({ showToast, closeTools, viewCenter, showAt }) and the hook reads it
// when it needs the studio, so the studio's closures are never dependencies.

import { useCallback, useEffect, useRef, useState } from "react";
import { AI_BUDDY_CONSENT_VERSION } from "../data/aiBuddy";

const CRAYON = "\u{1F58D}";
const IDLE = Object.freeze({ phase: "idle" });
// The answers that mean "Buddy is not for you here": the button goes away.
const NOT_FOR_YOU = new Set([401, 403, 404, 503]);
const LIMITS = { monthly_limit: "monthly", daily_limit: "daily", cooling_off: "cooling" };
// A tab that only learned from the status call that Buddy is thinking (a
// reload, a lost answer) hears nothing when the idea is refused, so it looks
// again now and then while the panel shows the thinking view.
const THINKING_POLL_MS = 4000;

function liveFromState(state) {
  if (state?.phase === "drawing" && state.bot && state.area) {
    return { phase: "drawing", bot: state.bot, area: state.area };
  }
  if (state?.phase === "thinking") return { phase: "thinking" };
  return IDLE;
}

async function readJson(response) {
  try {
    const body = await response.json();
    return body && typeof body === "object" ? body : {};
  } catch {
    return {};
  }
}

export function usePaintBuddy({ roomId, token, wanted, connected, apiRef }) {
  const [status, setStatus] = useState(null); // the last GET body, or null
  const [checkFailed, setCheckFailed] = useState(false);
  const [live, setLive] = useState(IDLE);
  const [busy, setBusy] = useState(null); // null | 'thinking' | 'consent' | 'stopping'
  const [problem, setProblem] = useState(null);
  const [panelOpen, setPanelOpen] = useState(false);

  // What the async handlers decide on, read at the moment an answer lands.
  const ref = useRef({
    active: false,
    roomId,
    token,
    visible: false,
    panelOpen: false,
    busy: null,
    epoch: 0, // bumped when the room or the account changes: late answers are dropped
    reads: 0, // only the newest status answer is used
    heard: 0, // buddy_state frames seen: a status answer older than one does not set `live`
  }).current;
  const active = Boolean(wanted && connected && token && roomId);
  ref.active = active;
  ref.roomId = roomId;
  ref.token = token;
  ref.visible = status?.enabled === true;

  const api = () => apiRef?.current || {};
  const url = () => `/api/rooms/${encodeURIComponent(ref.roomId)}/ai-buddy`;
  const headers = (json) => ({
    Authorization: `Bearer ${ref.token}`,
    ...(json ? { "Content-Type": "application/json" } : {}),
  });

  const showPanel = useCallback((open) => {
    ref.panelOpen = open;
    setPanelOpen(open);
  }, [ref]);

  const setBusyNow = useCallback((value) => {
    ref.busy = value;
    setBusy(value);
  }, [ref]);

  const refresh = useCallback(async () => {
    if (!ref.active) return;
    ref.reads += 1;
    const read = ref.reads;
    const epoch = ref.epoch;
    const heard = ref.heard;
    const stale = () => read !== ref.reads || epoch !== ref.epoch;
    let response;
    try {
      response = await fetch(`/api/rooms/${encodeURIComponent(ref.roomId)}/ai-buddy`, {
        headers: { Authorization: `Bearer ${ref.token}` },
        cache: "no-store",
      });
    } catch {
      if (!stale()) setCheckFailed(true);
      return;
    }
    const body = await readJson(response);
    if (stale()) return;
    if (response.ok && typeof body.enabled === "boolean") {
      setStatus(body);
      setCheckFailed(false);
      // A reloaded tab picks up a request or a drawing in progress here. While
      // this tab's own ask is in flight its answer decides, not this read.
      if (ref.busy !== "thinking" && heard === ref.heard) setLive(liveFromState(body.state));
      if (body.enabled !== true) showPanel(false);
      return;
    }
    if (NOT_FOR_YOU.has(response.status)) {
      setStatus({ enabled: false });
      setCheckFailed(false);
      showPanel(false);
      return;
    }
    setCheckFailed(true);
  }, [ref, showPanel]);

  // A different room or account starts from nothing.
  useEffect(() => {
    ref.epoch += 1;
    ref.busy = null;
    setStatus(null);
    setCheckFailed(false);
    setLive(IDLE);
    setBusy(null);
    setProblem(null);
    showPanel(false);
  }, [roomId, token, ref, showPanel]);

  // Look when this becomes the paying owner's own room, and again whenever the
  // connection comes back. While `wanted` flickers off (every reconnect drops
  // the payment flag until the handshake), nothing is cleared: the status, the
  // open panel and the typed idea stay.
  useEffect(() => {
    if (active) refresh();
  }, [active, roomId, token, refresh]);

  // The thinking view of a tab that has no ask of its own in flight.
  useEffect(() => {
    if (!panelOpen || live.phase !== "thinking" || busy === "thinking") return undefined;
    const timer = window.setInterval(() => refresh(), THINKING_POLL_MS);
    return () => window.clearInterval(timer);
  }, [panelOpen, live.phase, busy, refresh]);

  const open = () => {
    api().closeTools?.();
    setProblem(null);
    showPanel(true);
    refresh();
  };

  const close = useCallback(() => showPanel(false), [showPanel]);

  const ask = async (rawPrompt) => {
    if (ref.busy) return;
    const prompt = String(rawPrompt || "");
    if (!prompt.trim()) {
      setProblem("invalid_request");
      return;
    }
    if (!ref.active) {
      setProblem("network");
      return;
    }
    const epoch = ref.epoch;
    setProblem(null);
    setBusyNow("thinking");
    let near = null;
    try {
      const center = api().viewCenter?.();
      if (center && Number.isFinite(center.x) && Number.isFinite(center.y)) near = { x: center.x, y: center.y };
    } catch {
      near = null;
    }
    let response;
    try {
      response = await fetch(url(), {
        method: "POST",
        headers: headers(true),
        cache: "no-store",
        body: JSON.stringify({ prompt, consentVersion: AI_BUDDY_CONSENT_VERSION, ...(near ? { near } : {}) }),
      });
    } catch {
      if (epoch !== ref.epoch) return;
      setBusyNow(null);
      setProblem("network");
      refresh(); // the server may have taken it after all: show thinking or drawing then
      return;
    }
    const body = await readJson(response);
    if (epoch !== ref.epoch) return; // another room or account by now
    setBusyNow(null);
    if (response.ok && body.status === "drawing" && body.bot && body.area) {
      const drawing = { phase: "drawing", bot: body.bot, area: body.area };
      setLive(drawing);
      if (Number.isFinite(body.left)) setStatus((current) => (current ? { ...current, left: body.left } : current));
      if (ref.panelOpen) {
        showPanel(false);
        api().showAt?.(body.bot, body.area);
      } else {
        // They closed the panel while Buddy was thinking: they may be in the
        // middle of a stroke, so the view stays where it is.
        api().showToast?.("Buddy is drawing. Tap the crayon button to watch.");
      }
      refresh();
      return;
    }
    if (response.status === 401) {
      setProblem("unauthorized");
      return;
    }
    if (response.status === 403) {
      showPanel(false);
      refresh();
      return;
    }
    const code = typeof body.error === "string" ? body.error : "unknown";
    if (LIMITS[code]) {
      setStatus((current) => (current ? { ...current, left: 0, limit: LIMITS[code] } : current));
    } else if (code === "consent_required") {
      setStatus((current) => (current ? { ...current, consented: false } : current));
    }
    setProblem(code);
    refresh();
  };

  const stop = async () => {
    if (ref.busy || !ref.active) return;
    const epoch = ref.epoch;
    setBusyNow("stopping");
    try {
      await fetch(url(), { method: "DELETE", headers: headers(false), cache: "no-store" });
    } catch {
      if (epoch === ref.epoch) setProblem("network");
    }
    if (epoch !== ref.epoch) return;
    setBusyNow(null);
    refresh(); // the room's buddy_state says when it has really stopped
  };

  const showMe = () => {
    if (live.phase !== "drawing" || !live.bot || !live.area) return;
    showPanel(false);
    api().showAt?.(live.bot, live.area);
  };

  const changeConsent = async (on) => {
    if (ref.busy) return;
    if (!ref.active) {
      setProblem("network");
      return;
    }
    const epoch = ref.epoch;
    setProblem(null);
    setBusyNow("consent");
    let response;
    try {
      response = await fetch("/api/me/ai-buddy/consent", {
        method: on ? "PUT" : "DELETE",
        headers: headers(on),
        cache: "no-store",
        ...(on ? { body: JSON.stringify({ consentVersion: AI_BUDDY_CONSENT_VERSION }) } : {}),
      });
    } catch {
      if (epoch !== ref.epoch) return;
      setBusyNow(null);
      setProblem("network");
      return;
    }
    const body = await readJson(response);
    if (epoch !== ref.epoch) return;
    setBusyNow(null);
    if (response.ok && typeof body.consented === "boolean") {
      setStatus((current) => (current ? { ...current, consented: body.consented } : current));
      return;
    }
    if (response.status === 401) {
      setProblem("unauthorized");
      return;
    }
    if (response.status === 403) {
      showPanel(false);
      refresh();
      return;
    }
    setProblem(typeof body.error === "string" ? body.error : "unknown");
  };

  const grantConsent = () => changeConsent(true);
  const revokeConsent = () => changeConsent(false);

  // The room's buddy_state frames. Returns true when the message was this one.
  const onMessage = (data) => {
    if (data?.type !== "buddy_state") return false;
    ref.heard += 1;
    if (data.phase === "drawing") {
      setLive(data.bot && data.area ? { phase: "drawing", bot: data.bot, area: data.area } : { phase: "drawing" });
      if (!ref.visible) {
        api().showToast?.(`${CRAYON} The host asked Buddy the bot, an AI helper, to draw a picture.`);
      }
      return true;
    }
    if (data.phase === "idle") {
      if (ref.visible) {
        api().showToast?.(data.outcome === "done" ? "Buddy is done. Your turn to colour it in!" : "Buddy stopped drawing.");
        refresh();
      }
      setLive(IDLE);
      return true;
    }
    return true;
  };

  return {
    visible: status?.enabled === true,
    status,
    checkFailed,
    live,
    drawing: live.phase === "drawing",
    busy,
    problem,
    panelOpen,
    open,
    close,
    refresh,
    grantConsent,
    revokeConsent,
    ask,
    stop,
    showMe,
    onMessage,
  };
}
