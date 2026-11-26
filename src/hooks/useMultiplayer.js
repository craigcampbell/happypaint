import { useCallback, useEffect, useRef, useState } from "react";
import { getDeviceKey as localDeviceKey } from "../utils/deviceIdentity";
import { orderedFrameDecoder, supportsGzipFrames } from "../utils/wsInflate";
import { checkpointClientSupport } from "../utils/checkpointClient";
import { CHAT_CAPS, CHAT_GIVEN_BACK_COPY, CHAT_NOTE_MS, CHAT_NOTICE_ON, CHAT_PENDING_GRACE_MS, chatSettledCopy } from "../data/chatCheck.js";

// A fresh id for one chat message (16 hex), echoed back in its chat_settled.
function newChatClientId() {
  const bytes = new Uint8Array(8);
  try {
    window.crypto.getRandomValues(bytes);
  } catch {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// Realtime multiplayer client. Connects to the server's /ws relay, scoped to a
// room. The consumer supplies an `onMessage(data)` handler for canvas-affecting
// events (ops / history / clear / cursors); connection status, the user roster,
// and chat are tracked here for the UI.
//
// The socket URL is derived from the page origin so it works unchanged behind
// the Cloudflare tunnel (wss://drawesome.art/ws) and in local dev. A dev page
// served by Vite on :5173 is redirected to the server on :8787.

function resolveSocketUrl(roomId) {
  // NOTE: the auth token deliberately does NOT ride the URL, query strings
  // land in proxy/CDN access logs and browser history. Identity is sent as the
  // socket's first frame ({type:'auth', token}) instead; see onopen below.
  // `gz=1` opts into the server's shared gzipped history frame (wsInflate.js).
  const gz = supportsGzipFrames() ? "&gz=1" : "";
  // `cp=<renderer fingerprint>` opts into trusted checkpoint baselines: ONLY
  // when this bundle can actually verify them (compile-time fingerprint +
  // WebCrypto + bitmap decode, see utils/checkpointClient.js). Without it the
  // server sends the ordinary full history.
  const cpVersion = checkpointClientSupport();
  const cp = cpVersion ? `&cp=${cpVersion}` : "";
  const override = import.meta.env.VITE_WS_URL;
  if (override) {
    return `${override}?room=${encodeURIComponent(roomId)}${gz}${cp}`;
  }
  const proto = window.location.protocol === "https:" ? "wss" : "ws";
  let host = window.location.host;
  // Vite dev can run on a few local ports; the websocket lives on the node
  // server (8787). VITE_WS_URL remains the escape hatch for custom setups.
  if (import.meta.env.DEV) {
    const pageUrl = new URL(window.location.href);
    if (pageUrl.port && pageUrl.port !== "8787") {
      host = `${pageUrl.hostname}:8787`;
    }
  }
  return `${proto}://${host}/ws?room=${encodeURIComponent(roomId)}${gz}${cp}`;
}

function clientInfoPayload() {
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions();
    const nav = window.navigator || {};
    let pointer = "none";
    if (window.matchMedia?.("(pointer: coarse)").matches) pointer = "coarse";
    else if (window.matchMedia?.("(pointer: fine)").matches) pointer = "fine";
    return {
      type: "client_info",
      timezone: resolved.timeZone || null,
      locale: nav.language || resolved.locale || null,
      viewportW: window.innerWidth || null,
      viewportH: window.innerHeight || null,
      pointer,
      deviceKey: localDeviceKey(),
    };
  } catch {
    return { type: "client_info" };
  }
}

// `enabled` = false holds the socket closed (the studio waits for a stored
// sign-in to load, so a signed-in person never joins as a guest first).
export function useMultiplayer(roomId, onMessage, token, enabled = true) {
  const wsRef = useRef(null);
  const onMessageRef = useRef(onMessage);
  onMessageRef.current = onMessage;

  const shouldReconnectRef = useRef(true);
  const retryRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const pingTimerRef = useRef(null);

  const [connected, setConnected] = useState(false);
  const [familyRoom, setFamilyRoom] = useState(false);
  const [aiColoringPaid, setAiColoringPaid] = useState(false);
  // Page credits (spend flag on, accounts configured, socket signed in).
  const [coloringCredits, setColoringCredits] = useState(false);
  // The owner of this private room holds credit pages (its book stays open with spending off).
  const [aiPages, setAiPages] = useState(false);
  const [adSupported, setAdSupported] = useState(false);
  const [users, setUsers] = useState([]);
  const [self, setSelf] = useState(null);
  const [chat, setChat] = useState([]);
  // Artist studios (audience 'artist_public'): whether WE may draw. The server
  // is the authority, true everywhere except an artist room where we're not
  // the owner or an approved painter. Default true keeps the anonymous
  // commons unchanged; an artist room's handshake flips it to false.
  const [canPaint, setCanPaint] = useState(true);
  // The artist room's public profile (gallery description/tags + server-
  // derived event state). Null in every other audience.
  const [roomProfile, setRoomProfile] = useState(null);
  // Owner-only: the live paint-access request queue (session target ids).
  const [paintRequests, setPaintRequests] = useState([]);
  // Requester-side: the server's answer to our paint_request (pending /
  // approved / revoked / already). Null until we ask in this connection.
  const [paintStatus, setPaintStatus] = useState(null);
  // Chat checks (chat spec 5.12). `chatNotice` is 'checked' while the server's
  // gate or AI check runs (the chat strip). When the server settles messages,
  // our own line shows at once as a placeholder in `chatPending` (kept apart
  // from `chat`, which a reconnect replaces wholesale), until its chat_settled
  // arrives; a refused or handed-back one becomes a note in `chatNotes` for
  // CHAT_NOTE_MS, carrying its text so the composer can take it back. Memory
  // only: nothing here is stored in the browser.
  const [chatNotice, setChatNotice] = useState(null);
  const [chatPending, setChatPending] = useState([]);
  const [chatNotes, setChatNotes] = useState([]);
  const chatSettlesRef = useRef(false);
  const selfIdRef = useRef(null); // our id in this connection, to recognise our own delivered lines
  // Chat line ids this room has shown us, the placeholders the last socket left,
  // and that socket's user id: a line it delivered while we were reconnecting
  // arrives only in the new socket's chat_history, under the old id (its
  // chat_settled went to the old socket; a guest's name can change on reconnect).
  const chatSeenIdsRef = useRef(new Set());
  const chatLeftoverRef = useRef(new Set());
  const chatLeftoverAuthorsRef = useRef(new Set());
  // The placeholders' source of truth, updated synchronously: a chat_settled can
  // arrive before React renders the placeholder it settles.
  const chatPendingRef = useRef([]);
  const setPending = useCallback((next) => {
    chatPendingRef.current = next;
    setChatPending(next);
  }, []);
  const chatTimersRef = useRef(new Set());

  // Take settled placeholders out of chatPending; a refused or handed-back one
  // leaves a note (with its text, for the composer) that fades after
  // CHAT_NOTE_MS. Stable: it only touches state setters and refs.
  const settleChatLocally = useCallback((ids, outcome, reason) => {
    const settled = chatPendingRef.current.filter((p) => ids.has(p.clientId));
    if (!settled.length) return;
    setPending(chatPendingRef.current.filter((p) => !ids.has(p.clientId)));
    const note = outcome === "refused" || outcome === "given_back"
      ? chatSettledCopy(outcome, reason) || CHAT_GIVEN_BACK_COPY.unchecked
      : null;
    if (!note) return;
    const at = Date.now();
    const notes = settled.map((p) => ({ clientId: p.clientId, note, text: p.message, outcome, reason: reason || null, ts: at }));
    setChatNotes((list) => [...list.filter((n) => !ids.has(n.clientId)), ...notes].slice(-4));
    const timer = window.setTimeout(() => {
      chatTimersRef.current.delete(timer);
      setChatNotes((list) => list.filter((n) => !ids.has(n.clientId) || n.ts !== at));
    }, CHAT_NOTE_MS);
    chatTimersRef.current.add(timer);
  }, [setPending]);
  // A new room starts with no placeholders or notes from the last one.
  useEffect(() => {
    setPending([]);
    setChatNotes([]);
    chatSeenIdsRef.current = new Set();
    chatLeftoverRef.current = new Set();
    chatLeftoverAuthorsRef.current = new Set();
  }, [roomId, setPending]);
  useEffect(() => () => {
    for (const timer of chatTimersRef.current) window.clearTimeout(timer);
    chatTimersRef.current.clear();
  }, []);

  const connect = useCallback(() => {
    const existing = wsRef.current;
    if (existing && (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)) {
      return;
    }
    shouldReconnectRef.current = true;
    // Wait for this connection’s room entitlement before requesting inventory.
    setAdSupported(false);
    setFamilyRoom(false);
    setAiColoringPaid(false);
    setColoringCredits(false);
    setAiPages(false);

    let ws;
    try {
      ws = new WebSocket(resolveSocketUrl(roomId));
    } catch {
      // Malformed URL or blocked, retry shortly.
      reconnectTimerRef.current = window.setTimeout(connect, 2000);
      return;
    }
    wsRef.current = ws;
    ws.binaryType = "arraybuffer"; // the gzipped history frame (see wsInflate.js)

    ws.onmessage = orderedFrameDecoder((text) => {
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        return;
      }
      if (!data || typeof data !== "object" || Array.isArray(data)) return;
      // UI-level bookkeeping handled here; everything else flows to the consumer.
      switch (data.type) {
        case "connected":
          setAdSupported(data.adFree === false);
          setFamilyRoom(data.familyRoom === true);
          setAiColoringPaid(data.aiColoringPaid === true);
          setColoringCredits(data.coloringCredits === true);
          setAiPages(data.aiPages === true);
          setSelf({ id: data.userId, name: data.userName, color: data.userColor });
          // The last socket's id, while it left placeholders (see chat_history).
          if (chatPendingRef.current.length && selfIdRef.current) chatLeftoverAuthorsRef.current.add(selfIdRef.current);
          selfIdRef.current = data.userId;
          // Artist-studio handshake: paint permission + the room's public
          // profile. Other audiences send canPaint:true / roomProfile:null,
          // which is exactly the default a fresh socket starts from.
          setCanPaint(data.canPaint !== false);
          setRoomProfile(data.roomProfile || null);
          // A reconnect re-derives access from the handshake, a stale
          // "pending" from the previous socket must not linger.
          setPaintStatus(null);
          setPaintRequests([]);
          // Chat checks: the strip, and whether our messages get chat_settled.
          setChatNotice(data.chatNotice === CHAT_NOTICE_ON ? CHAT_NOTICE_ON : null);
          chatSettlesRef.current = data.chatSettles === true;
          // Placeholders from the previous socket: the server may still deliver
          // them under this one (a signed-in sender), so wait, then hand back
          // whatever is still unsettled.
          if (chatPendingRef.current.length) {
            const leftover = new Set(chatPendingRef.current.map((p) => p.clientId));
            chatLeftoverRef.current = new Set(leftover);
            const timer = window.setTimeout(() => {
              chatTimersRef.current.delete(timer);
              settleChatLocally(leftover, "given_back", "unchecked");
            }, CHAT_PENDING_GRACE_MS);
            chatTimersRef.current.add(timer);
          }
          break;
        case "billing_entitlement":
          setAdSupported(data.adFree === false);
          setFamilyRoom(data.familyRoom === true);
          setAiColoringPaid(data.aiColoringPaid === true);
          setColoringCredits(data.coloringCredits === true);
          setAiPages(data.aiPages === true);
          break;
        case "role_changed":
          // Server-authoritative paint access change (approve/revoke/promote/
          // demote, the frame always carries canPaint). The App dispatcher
          // also sees this frame and handles the stroke abort + status copy.
          if (data.canPaint !== undefined) setCanPaint(data.canPaint !== false);
          break;
        case "room_profile":
          // Friends -> artist_public conversion mid-session (explicit publish):
          // the profile block rides along; canPaint arrives per-member via
          // role_changed just before this.
          setRoomProfile(data.roomProfile || null);
          break;
        case "paint_requests":
          // Owner-only queue of live access requests (session target ids).
          setPaintRequests(Array.isArray(data.requests) ? data.requests : []);
          break;
        case "paint_requested":
          // The server's answer to our request (or an owner's decision):
          // pending | approved | revoked | already.
          setPaintStatus(typeof data.status === "string" ? data.status : null);
          break;
        case "rename_rejected":
          // The server refused our new name and kept the old one (it echoes
          // it): undo sendRename's optimistic badge. The App shows the reason.
          if (typeof data.name === "string" && data.name) {
            setSelf((current) => (current ? { ...current, name: data.name } : current));
          }
          break;
        case "userList":
          setUsers(data.users || []);
          break;
        case "userJoined":
        case "userLeft":
          if (data.userList) setUsers(data.userList);
          break;
        case "chat":
          // Keep the whole line (msgId keys tapbacks/replies). Arrival time
          // drives the ambient overlay's fade, the server ts can lag it.
          setChat((current) => [...current.slice(-79), { ...data, arrivedAt: Date.now() }]);
          if (data.msgId != null) chatSeenIdsRef.current.add(data.msgId);
          // Our own line, delivered as typed: it replaces its placeholder now
          // (its chat_settled follows in the same tick and finds nothing left).
          if (data.user && data.user.id === selfIdRef.current && chatPendingRef.current.length) {
            const mine = chatPendingRef.current.find((p) => p.message === data.message && p.doodle === Boolean(data.doodle));
            if (mine) setPending(chatPendingRef.current.filter((p) => p !== mine));
          }
          break;
        case "chat_history":
          // Server catch-up on join: seed the log with recent messages (no
          // arrivedAt, history shouldn't flash through the ambient overlay).
          setChat(Array.isArray(data.messages) ? data.messages.slice(-50) : []);
          {
            // A placeholder the last socket left, delivered meanwhile: a line we had
            // not seen, from that socket, as typed. It is sent, not handed back.
            // The server also replays that socket's chat_settled frames to this one
            // when it joins (by clientId, whatever the gate cleaned or masked); this
            // text match is only the fallback for a line typed exactly as delivered.
            const lines = Array.isArray(data.messages) ? data.messages : [];
            const seen = chatSeenIdsRef.current;
            const leftover = chatLeftoverRef.current;
            const authors = chatLeftoverAuthorsRef.current;
            if (leftover.size && authors.size && chatPendingRef.current.length) {
              const fresh = lines.filter((m) => m && !m.system && m.msgId != null && !seen.has(m.msgId)
                && m.user && authors.has(m.user.id));
              let pending = chatPendingRef.current;
              for (const line of fresh) {
                const mine = pending.find((p) => leftover.has(p.clientId) && p.message === line.message && p.doodle === Boolean(line.doodle));
                if (!mine) continue;
                leftover.delete(mine.clientId);
                pending = pending.filter((p) => p !== mine);
              }
              if (pending !== chatPendingRef.current) setPending(pending);
            }
            chatSeenIdsRef.current = new Set(lines.filter((m) => m && m.msgId != null).map((m) => m.msgId));
          }
          break;
        case "chat_react": {
          // A tapback count changed on one bubble. Bail with the SAME array
          // reference when the line isn't in our window, no re-render.
          setChat((current) => {
            const at = current.findIndex((m) => m.msgId === data.msgId);
            if (at < 0) return current;
            const m = current[at];
            const reactions = { ...(m.reactions || {}) };
            if (data.count > 0) reactions[data.emoji] = data.count;
            else delete reactions[data.emoji];
            const next = current.slice();
            next[at] = { ...m, reactions };
            return next;
          });
          break;
        }
        case "chat_doodle_removed": {
          // Admin takedown: strip the image from any line referencing it.
          setChat((current) => {
            if (!current.some((m) => m.doodle === data.doodle)) return current;
            return current.map((m) => (m.doodle === data.doodle ? { ...m, doodle: undefined, message: m.message || "[removed]" } : m));
          });
          break;
        }
        case "chat_react_self": {
          // Private ack: OUR toggle landed, highlight (or un-highlight) the chip.
          setChat((current) => {
            const at = current.findIndex((m) => m.msgId === data.msgId);
            if (at < 0) return current;
            const m = current[at];
            const mine = { ...(m.myReacts || {}) };
            if (data.on) mine[data.emoji] = true;
            else delete mine[data.emoji];
            const next = current.slice();
            next[at] = { ...m, myReacts: mine };
            return next;
          });
          break;
        }
        case "chat_settled":
          // One of our messages settled: sent (its line arrives as `chat`, or
          // never, for a Draw & Guess guess), refused or handed back.
          if (typeof data.clientId === "string") settleChatLocally(new Set([data.clientId]), data.outcome, data.reason);
          break;
        default:
          break;
      }
      onMessageRef.current?.(data);
    }, () => wsRef.current === ws);

    ws.onopen = () => {
      setConnected(true);
      retryRef.current = 0;
      // FIRST frame is always auth (token or null), the server holds the join
      // until it arrives, so identity lands without ever touching the URL.
      // userKey is this device's own random id (the same one the gallery sync
      // uses) and is what lets a moderation block stick for a guest with no
      // account. It is never a name, an email, or anything a person typed, and
      // its absence is fine, an older server simply ignores the extra field.
      // caps: this bundle shows the chat strip and the sender's own notes
      // (chat spec 4.2); without it the server sends old-style personal lines.
      ws.send(JSON.stringify({ type: "auth", token: token || null, userKey: localDeviceKey(), caps: [CHAT_CAPS] }));
      ws.send(JSON.stringify(clientInfoPayload()));
      pingTimerRef.current = window.setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" }));
      }, 25000);
    };

    ws.onclose = () => {
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      if (wsRef.current !== ws || !shouldReconnectRef.current) return;
      setConnected(false);
      setFamilyRoom(false);
      setAiColoringPaid(false);
      setColoringCredits(false);
      setAiPages(false);
      const delay = Math.min(1000 * 2 ** retryRef.current, 15000);
      retryRef.current += 1;
      reconnectTimerRef.current = window.setTimeout(connect, delay);
    };

    ws.onerror = () => { /* onclose drives the retry */ };
  }, [roomId, token, settleChatLocally, setPending]);

  useEffect(() => {
    if (!enabled) return undefined;
    connect();
    return () => {
      shouldReconnectRef.current = false;
      if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
      if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
      const closing = wsRef.current;
      wsRef.current = null;
      closing?.close();
    };
  }, [connect, enabled]);

  const send = useCallback((payload) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  // Permanently tear down the socket and stop reconnecting (used when a host
  // kicks us, otherwise the auto-reconnect would silently put us right back).
  const disconnect = useCallback(() => {
    shouldReconnectRef.current = false;
    if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
    if (pingTimerRef.current) window.clearInterval(pingTimerRef.current);
    const ws = wsRef.current;
    wsRef.current = null;
    ws?.close();
    setConnected(false);
    setFamilyRoom(false);
    setAiColoringPaid(false);
    setColoringCredits(false);
    setAiPages(false);
  }, []);

  const sendOp = useCallback((op) => send({ type: "op", op }), [send]);
  // A received checkpoint failed verification: turn checkpoints off for THIS
  // connection and ask the server for the ordinary full-history baseline
  // instead (one-shot, the App guards against re-sending so a bad server
  // can't loop us).
  const sendCheckpointNack = useCallback(() => send({ type: "checkpoint_nack" }), [send]);
  // Upload a client-rendered mural snapshot for late-joiner catch-up (the
  // server elects one member via snapshot_request; see the join handler).
  const sendSnapshot = useCallback((opId, dataUrl) => send({ type: "snapshot", opId, dataUrl }), [send]);
  // A small JPEG of the mural for the admin room list (server elects a member
  // via thumb_request on a timer; see sweepRoomThumbs in server.js).
  const sendThumb = useCallback((dataUrl) => send({ type: "thumb", dataUrl }), [send]);
  const sendCursor = useCallback((x, y, drawing) => send({ type: "cursor", x, y, drawing }), [send]);
  // In an animation room `frameId` scopes the clear to one shared frame;
  // omitted (legacy rooms) it wipes the whole mural.
  const sendClear = useCallback((frameId) => send(frameId ? { type: "clear", frameId } : { type: "clear" }), [send]);
  const sendRestore = useCallback(() => send({ type: "undo_clear" }), [send]);
  const sendSheet = useCallback((sheetId) => send({ type: "set_sheet", sheetId }), [send]);
  // Trace-a-photo: upload a user photo as the room's traced underlay. The image
  // rides the WS once (host/private-gated + validated server-side); everyone
  // then loads it through the normal sheet path.
  const sendTracePhoto = useCallback((image) => send({ type: "set_trace_photo", image }), [send]);
  const sendChat = useCallback(
    (message, replyToId, doodle) => {
      // While the server settles messages, our own line shows at once (a
      // placeholder) and everyone else sees it after the check.
      const ws = wsRef.current;
      const clientId = chatSettlesRef.current && ws && ws.readyState === WebSocket.OPEN ? newChatClientId() : null;
      if (clientId) {
        const placeholder = { clientId, message: typeof message === "string" ? message : "", doodle: Boolean(doodle), ts: Date.now() };
        setPending([...chatPendingRef.current.slice(-9), placeholder]);
      }
      send({
        type: "chat",
        message,
        ...(replyToId != null ? { replyToId } : {}),
        ...(doodle ? { doodle } : {}), // a "doodle reply" dataURL (validated server-side)
        ...(clientId ? { clientId } : {}),
      });
    },
    [send, setPending],
  );
  // iMessage-style tapback toggle on one bubble (server allowlists the emoji).
  const sendChatReact = useCallback((msgId, emoji) => send({ type: "chat_react", msgId, emoji }), [send]);
  // Big animated hype reaction over the canvas (curated kinds, server-limited).
  const sendHype = useCallback((kind) => send({ type: "hype", kind }), [send]);
  const sendRename = useCallback(
    (name, color) => {
      send({ type: "rename", name, color });
      // Optimistically reflect the change in our own presence.
      setSelf((current) => (current ? { ...current, name: name ?? current.name, color: color ?? current.color } : current));
    },
    [send],
  );

  // Artist studios: a signed-in viewer asks the owner for paint access; the
  // owner grants/dismisses by the request's SESSION target id (never a name
  // or profile id). Offline approved painters are revoked over REST instead.
  const sendPaintRequest = useCallback(() => send({ type: "paint_request" }), [send]);
  const sendPaintApprove = useCallback((targetId) => send({ type: "paint_approve", targetId }), [send]);
  const sendPaintRevoke = useCallback((targetId) => send({ type: "paint_revoke", targetId }), [send]);

  // Host-only room controls (the server enforces that the sender is a host).
  const sendLock = useCallback(() => send({ type: "lock" }), [send]);
  const sendUnlock = useCallback(() => send({ type: "unlock" }), [send]);
  const sendKick = useCallback((targetId) => send({ type: "kick", targetId }), [send]);
  const sendMute = useCallback((targetId, muted) => send({ type: "mute", targetId, muted }), [send]);
  const sendRenameRoom = useCallback((name) => send({ type: "rename_room", name }), [send]);
  const sendPromote = useCallback((targetId) => send({ type: "promote", targetId }), [send]);
  const sendDemote = useCallback((targetId) => send({ type: "demote", targetId }), [send]);

  // Wet-canvas toggle + theme voting (permissions enforced server-side:
  // host-only in public rooms, any member in private rooms).
  const sendSetWet = useCallback((wet) => send({ type: "set_wet", wet }), [send]);
  // Brush mode (realistic | fun): the same host/member power model as set_wet.
  const sendSetBrushMode = useCallback((brushMode) => send({ type: "set_brush_mode", brushMode }), [send]);
  // Shared animation: private-room hosts flip the film strip on/off; frame
  // structure mutations are relayed and the server echoes them to EVERYONE
  // (including the sender) so all clients apply them in server order.
  const sendSetAnimation = useCallback((enabled) => send({ type: "set_animation", enabled }), [send]);
  const sendFrameAdd = useCallback(
    (afterFrameId, duplicateOf, sceneId) =>
      send({ type: "frame_add", afterFrameId: afterFrameId || null, duplicateOf: duplicateOf || null, sceneId: sceneId || null }),
    [send],
  );
  const sendFrameDel = useCallback((frameId) => send({ type: "frame_del", frameId }), [send]);
  const sendFrameMove = useCallback((frameId, toIndex) => send({ type: "frame_move", frameId, toIndex }), [send]);
  const sendFrameDuration = useCallback((frameId, durationMs) => send({ type: "frame_duration", frameId, durationMs }), [send]);
  // Scenes: page one scene's frames+ops in (memory stays at a scene's worth);
  // scene creation/deletion is host-only (enforced server-side). An optional
  // `frameId` tells the server which cel we'll land on first (checkpoint build
  // priority); older servers simply ignore it, and old call shapes stay valid.
  const sendSceneFetch = useCallback(
    (sceneId, frameId) => send(frameId ? { type: "scene_fetch", sceneId, frameId } : { type: "scene_fetch", sceneId }),
    [send],
  );
  const sendSceneAdd = useCallback(() => send({ type: "scene_add" }), [send]);
  const sendSceneDel = useCallback((sceneId) => send({ type: "scene_del", sceneId }), [send]);
  // Scene timing: loop count + camera move (host-only, server-enforced).
  const sendSceneSet = useCallback((sceneId, patch) => send({ type: "scene_set", sceneId, ...patch }), [send]);
  const sendLayerPatch = useCallback(
    (frameId, layerId, patch) => send({ type: "layer_patch", frameId: frameId || null, layerId, patch }),
    [send],
  );
  const sendLayerAdd = useCallback(
    (frameId, afterLayerId, name) =>
      send({ type: "layer_add", frameId: frameId || null, afterLayerId: afterLayerId || null, ...(name ? { name } : {}) }),
    [send],
  );
  const sendLayerDel = useCallback((frameId, layerId) => send({ type: "layer_del", frameId: frameId || null, layerId }), [send]);
  const sendLayerMove = useCallback(
    (frameId, layerId, toIndex) => send({ type: "layer_move", frameId: frameId || null, layerId, toIndex }),
    [send],
  );
  // Duplicate (copy the layer's ops under fresh ids) and merge (re-tag onto the
  // layer below, then remove). Both are the SERVER's call, the pixels are the
  // ops' doing, so only the server can make them shared.
  const sendLayerDup = useCallback((frameId, layerId) => send({ type: "layer_dup", frameId: frameId || null, layerId }), [send]);
  const sendLayerMerge = useCallback((frameId, layerId) => send({ type: "layer_merge", frameId: frameId || null, layerId }), [send]);
  const sendLayerFlatten = useCallback((frameId) => send({ type: "layer_flatten", frameId: frameId || null }), [send]);
  // Film soundtrack: a dataURL to set, null to remove (host/member gate server-side).
  const sendSoundtrack = useCallback((audio, name, durationMs) => send({ type: "set_soundtrack", audio, name: name || null, durationMs: durationMs || 0 }), [send]);
  // Productions: tie segment rooms into one film (host-only, server-enforced).
  const sendProductionCreate = useCallback((title) => send({ type: "production_create", title: title || null }), [send]);
  const sendProductionAddSegment = useCallback(() => send({ type: "production_add_segment" }), [send]);
  const sendProductionRename = useCallback((title) => send({ type: "production_rename", title }), [send]);
  // Crew presence (COLD path, sent on frame-select / scene-switch / join, never
  // per stroke) + the "come look at my frame!" beacon. Both ephemeral, relayed.
  const sendFramePresence = useCallback((sceneId, frameId) => send({ type: "frame_presence", sceneId: sceneId || null, frameId: frameId || null }), [send]);
  const sendBeacon = useCallback((sceneId, frameId) => send({ type: "beacon", sceneId: sceneId || null, frameId: frameId || null }), [send]);
  // Confetti cheer on a frame (curated emoji, ephemeral).
  const sendCheer = useCallback((frameId, emoji) => send({ type: "cheer", frameId: frameId || null, emoji }), [send]);
  // Ephemeral emoji reaction dropped at a world point (never persisted).
  const sendReaction = useCallback((emoji, x, y) => send({ type: "reaction", emoji, x, y }), [send]);
  const sendVoteStart = useCallback(() => send({ type: "vote_start" }), [send]);
  const sendVote = useCallback((choice) => send({ type: "vote", choice }), [send]);
  // Creative room capabilities. The server owns/persists canonical room state;
  // clients send only bounded ids/values.
  const sendSetSymmetry = useCallback((mode) => send({ type: "set_symmetry", mode }), [send]);
  const sendQuestNominate = useCallback((missionId) => send({ type: "quest_nominate", missionId }), [send]);
  const sendQuestReset = useCallback(() => send({ type: "quest_reset" }), [send]);
  const sendStorybookCaption = useCallback(
    (sceneId, caption) => send({ type: "storybook_caption", sceneId, caption }),
    [send],
  );
  const sendStorybookLock = useCallback(
    (sceneId, locked) => send({ type: "storybook_lock", sceneId, locked }),
    [send],
  );
  const sendStorybookMove = useCallback(
    (sceneId, toIndex) => send({ type: "storybook_move", sceneId, toIndex }),
    [send],
  );
  // Draw & Guess: guesses ride normal sendChat (server checks them). These
  // control the round: the drawer/host can skip, a private-room host toggles the
  // game on/off. Incoming game_* messages auto-forward to the App dispatcher.
  const sendGameSkip = useCallback(() => send({ type: "game_skip" }), [send]);
  const sendSetGame = useCallback((enabled) => send({ type: "set_game", enabled }), [send]);
  // Public canvas refresh: vote to keep this canvas for another cycle, or fork
  // it into your own private room before it resets.
  const sendWipeKeep = useCallback(() => send({ type: "wipe_keep" }), [send]);
  const sendForkPrivate = useCallback(() => send({ type: "fork_private" }), [send]);
  // Member wipes: ASK to wipe the mural (optionally for a fresh coloring
  // sheet), the server runs the countdown, or a room vote at 3+ people.
  const sendWipeRequest = useCallback((sheetId) => send(sheetId ? { type: "wipe_request", sheetId } : { type: "wipe_request" }), [send]);
  const sendWipeVote = useCallback((id, yes) => send({ type: "wipe_vote", id, yes: !!yes }), [send]);
  const sendWipeCancel = useCallback((id) => send({ type: "wipe_cancel", id }), [send]);
  // Draw Phone (telephone): a private-room host toggles it / starts a game; each
  // player submits their page (a drawn PNG or a text guess) per round; the host
  // can force-advance. Incoming phone_* messages auto-forward to the dispatcher.
  const sendSetPhone = useCallback((enabled) => send({ type: "set_phone", enabled }), [send]);
  const sendPhoneStart = useCallback(() => send({ type: "phone_start" }), [send]);
  const sendPhoneSubmit = useCallback((payload) => send({ type: "phone_submit", ...payload }), [send]);
  const sendPhoneSkip = useCallback(() => send({ type: "phone_skip" }), [send]);
  // Paint bots and the Messy Bots round: one message type, the action says what
  // is asked for (state, doodle_on, doodle_off, home, messy_start, messy_stop).
  const sendBots = useCallback((action) => send({ type: "bots", action }), [send]);

  // Moderation: report whether we can run the in-browser watcher, flag a region,
  // and (host-only, enforced server-side) reversibly hide / restore / remove ops.
  const sendWatcherAck = useCallback((capable) => send({ type: "watcher_ack", capable }), [send]);
  const sendFlag = useCallback((payload) => send({ type: "flag", ...payload }), [send]);
  const sendModHide = useCallback((opIds) => send({ type: "mod_hide", opIds }), [send]);
  const sendModRestore = useCallback((opIds) => send({ type: "mod_restore", opIds }), [send]);
  const sendModRemove = useCallback((opIds) => send({ type: "mod_remove", opIds }), [send]);

  return {
    connected, adSupported, familyRoom, aiColoringPaid, coloringCredits, aiPages, users, self, chat, disconnect, canPaint, roomProfile, paintRequests, paintStatus,
    sendOp, sendCheckpointNack, sendSnapshot, sendThumb, sendCursor, sendClear, sendRestore, sendSheet, sendTracePhoto, sendRename, sendChat, sendChatReact, sendHype,
    sendPaintRequest, sendPaintApprove, sendPaintRevoke,
    sendLock, sendUnlock, sendKick, sendMute, sendRenameRoom, sendPromote, sendDemote,
    sendSetWet, sendSetBrushMode, sendVoteStart, sendVote, sendReaction, sendSetSymmetry,
    sendQuestNominate, sendQuestReset, sendStorybookCaption, sendStorybookLock, sendStorybookMove,
    sendGameSkip, sendSetGame,
    sendSetPhone, sendPhoneStart, sendPhoneSubmit, sendPhoneSkip,
    sendWipeKeep, sendForkPrivate, sendWipeRequest, sendWipeVote, sendWipeCancel,
    sendSetAnimation, sendFrameAdd, sendFrameDel, sendFrameMove, sendFrameDuration,
    sendLayerAdd, sendLayerDel, sendLayerMove, sendLayerPatch, sendLayerDup, sendLayerMerge, sendLayerFlatten,
    sendSceneFetch, sendSceneAdd, sendSceneDel, sendSceneSet, sendSoundtrack,
    sendProductionCreate, sendProductionAddSegment, sendProductionRename,
    sendFramePresence, sendBeacon, sendCheer,
    sendWatcherAck, sendFlag, sendModHide, sendModRestore, sendModRemove,
    sendBots,
    chatNotice, chatPending, chatNotes,
  };
}
