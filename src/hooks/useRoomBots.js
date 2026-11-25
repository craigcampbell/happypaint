// Paint bots in a room, and the Messy Bots round, as the studio sees them.
//
// The server owns everything: which bots are in the room (`bots_state`), the
// round and its clock (`messy_state`, `messy_tick`), and what was refused
// (`bots_denied`). This hook keeps the last of each, sends the six `bots`
// actions, and runs the few things a round does to the player's own studio:
// fit the view to the play area, hand them a big eraser for the round, give
// their brush back afterwards, keep the canvas still while the picture is
// put back, and credit the play Drops once.
//
// It never needs the studio's closures as dependencies: App.jsx fills
// `apiRef.current` on every render and the hook reads it when a message
// arrives.

import { useCallback, useEffect, useRef, useState } from "react";
import { earnDropsForGameRound } from "../utils/economy";

const ROBOT = "\u{1F916}";
const RESTING = "The paint bots are having a rest right now.";

// What a refused action says (bots_denied.reason).
const DENIED = {
  not_host: "Only the host can do that.",
  not_private: "Messy Bots is played in private rooms. Open a fresh room to play.",
  room_kind: "Paint bots cannot come into this kind of room.",
  locked: "Unlock the canvas first.",
  too_big: "This picture is too big for a messy round. Play in a fresh room instead.",
  no_room: "There is not enough empty space for a mess here.",
  busy: "A round is already running.",
  cooldown: "Give it a few seconds, then start again.",
  server_busy: "The paint bots are busy elsewhere. Try again in a minute.",
  too_many: "The paint bots are already in two of your other rooms. Close one, then try again.",
  off: RESTING,
  paused: RESTING,
  slow_down: "Slow down a little.",
};

// The eraser a round hands out is at least this big (the size slider's top).
const ROUND_ERASER_SIZE = 120;
// How long the canvas may stay still waiting for the picture to come back.
const SHIELD_AFTER_DONE_MS = 4000;
const SHIELD_SWEEP_MS = 8000;
// After a reconnect, how long a round's eraser waits to hear the round is
// still on before the player's own brush is handed back.
const SWAP_CONFIRM_MS = 3000;
// A round we stopped hearing about (the connection dropped) does not hold
// Undo hostage for ever.
const ROUND_STALE_MS = 15000;
// While the picture is being put back the end card says so. How often the
// studio is asked whether it has finished, and when to stop asking.
const RESTORE_POLL_MS = 250;
const RESTORE_MAX_MS = 120000;

function joinNames(names) {
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

function shortName(bot) {
  return String(bot?.name || "").replace(/\s+the bot$/i, "") || "A bot";
}

function arrivalToast(doodlers) {
  const names = joinNames(doodlers.map(shortName));
  return doodlers.length === 1
    ? `${ROBOT} Paint bot ${names} is here to doodle. It is a bot, not a person.`
    : `${ROBOT} Paint bots ${names} are here to doodle. They are bots, not people.`;
}

export function useRoomBots({ send, connected, isHost, audience, apiRef }) {
  const [state, setState] = useState(null); // the last bots_state, or null
  const [messy, setMessy] = useState(null); // the round, with receivedAt
  const [panelOpen, setPanelOpen] = useState(false);
  const [cardDismissed, setCardDismissed] = useState(false);
  const [shield, setShield] = useState(false);
  const [notice, setNotice] = useState(null); // the last refusal, for the panel
  // True from a round's result until the picture is back on this screen. In
  // a room with thousands of strokes that takes a while, and the canvas
  // takes no new stroke meanwhile.
  const [restoring, setRestoring] = useState(false);

  // Messages arrive between renders, so what the handlers decide on lives in
  // a ref and the state above only mirrors it for the screen.
  const live = useRef({
    state: null,
    messy: null,
    greeted: false, // the arrival toast was shown on this connection
    swap: null, // { roundId, wasEraser, size } while a round's eraser is in force
    swappedRound: null, // a round hands out its eraser once
    fitRound: null, // a round moves the view once
    doneRound: null, // a round's result is acted on once
    credited: new Set(), // rounds whose Drops were credited from this page
    reloadPending: false, // the picture is about to be sent again
    panelOpen: false,
    shieldTimer: 0,
    swapTimer: 0,
    restore: null, // { timer, since, sawHistory } while the picture is being put back
  }).current;

  useEffect(() => () => {
    window.clearTimeout(live.shieldTimer);
    window.clearTimeout(live.swapTimer);
    window.clearInterval(live.restore?.timer);
  }, [live]);

  const api = () => apiRef.current || {};

  const showPanel = useCallback((open) => {
    live.panelOpen = open;
    setPanelOpen(open);
  }, [live]);

  const lowerShield = () => {
    window.clearTimeout(live.shieldTimer);
    live.shieldTimer = 0;
    setShield(false);
  };

  // Stop the canvas taking touches until the picture is back. A stroke that
  // is half drawn when the reload lands is the one thing the reload handles
  // badly, so it is finished first, whatever the tool.
  const raiseShield = (ms) => {
    if (!live.reloadPending) {
      api().abortActiveStroke?.();
    }
    live.reloadPending = true;
    setShield(true);
    window.clearTimeout(live.shieldTimer);
    live.shieldTimer = window.setTimeout(lowerShield, ms);
  };

  const endRestore = () => {
    if (!live.restore) return;
    window.clearInterval(live.restore.timer);
    live.restore = null;
    setRestoring(false);
  };

  // The round's result said the room is being sent again. The picture is back
  // once that history has arrived and the studio has finished replaying it.
  // The studio is asked, not told: its replay has many ways to end (done,
  // superseded, refused) and all of them leave "not replaying" behind.
  const beginRestore = () => {
    endRestore();
    const restore = { timer: 0, since: Date.now(), sawHistory: false };
    restore.timer = window.setInterval(() => {
      const waited = Date.now() - restore.since;
      const replaying = Boolean(api().replayActive?.());
      // No history ever came (the reload went to a connection that dropped):
      // the shield's own wait is the limit, there is nothing to watch.
      const settled = restore.sawHistory ? !replaying : waited >= SHIELD_AFTER_DONE_MS && !replaying;
      if (settled || waited >= RESTORE_MAX_MS) endRestore();
    }, RESTORE_POLL_MS);
    live.restore = restore;
    setRestoring(true);
  };

  // Give back the brush and size the player had before the round. The brush
  // only while the eraser is still the tool in hand: someone who picked
  // another brush during the round keeps it. The size comes back either way
  // unless the player set a size of their own during the round: the round
  // raised the one size setting every tool shares, and a marker picked in
  // mid-round would otherwise stay as wide as the round's eraser for good.
  const restoreTool = () => {
    const swap = live.swap;
    live.swap = null;
    window.clearTimeout(live.swapTimer);
    live.swapTimer = 0;
    if (!swap) return;
    const studio = api();
    if (!studio.eraserActive) {
      if (Number(studio.brushSize) === swap.roundSize && swap.size !== swap.roundSize) {
        studio.setBrushSize?.(swap.size);
      }
      return;
    }
    if (!swap.wasEraser) studio.activatePaint?.();
    studio.setBrushSize?.(swap.size);
  };

  const onConnected = () => {
    live.state = null;
    live.messy = null;
    live.greeted = false;
    live.reloadPending = false;
    setState(null);
    setMessy(null);
    setNotice(null);
    lowerShield();
    endRestore(); // the join curtain covers a reconnect's own reload
    // A round's eraser stays in hand across a dropped connection only if the
    // server says the round is still on. It says so right after the join; if
    // nothing comes, the round is over and the player's brush comes back.
    if (live.swap) {
      window.clearTimeout(live.swapTimer);
      live.swapTimer = window.setTimeout(restoreTool, SWAP_CONFIRM_MS);
    }
    // An open panel shows nothing until it hears what is true in the room now.
    if (live.panelOpen) send?.("state");
  };

  const onHistory = () => {
    if (live.restore) live.restore.sawHistory = true;
    if (!live.reloadPending) return;
    // The picture the round left behind is being replaced: nothing in the
    // undo stacks matches it any more. The canvas refuses new strokes by
    // itself while the reload is applied.
    live.reloadPending = false;
    api().clearUndo?.();
    lowerShield();
  };

  const onBotsState = (data) => {
    const next = { ...data, bots: Array.isArray(data.bots) ? data.bots : [] };
    live.state = next;
    setState(next);
    // Once per connection, say out loud that the newcomers are bots. A
    // round's own bots are introduced by the round's card and HUD instead.
    const doodlers = next.bots.filter((bot) => bot && bot.role === "doodle");
    if (doodlers.length && !live.greeted) {
      live.greeted = true;
      api().showToast?.(arrivalToast(doodlers));
    }
  };

  const creditDrops = (roundId, drops) => {
    if (!(drops > 0) || live.credited.has(roundId)) return;
    live.credited.add(roundId);
    const studio = api();
    const cur = studio.economyRef?.current;
    if (!cur) return;
    const next = earnDropsForGameRound(cur, "messy-bots", roundId, drops);
    if (next !== cur) studio.persistEconomy?.(next);
  };

  const onMessyState = (round) => {
    const prev = live.messy;
    if (!round || typeof round !== "object") {
      // The result came down (or there is no round): nothing is left to show.
      live.messy = null;
      setMessy(null);
      restoreTool();
      return;
    }
    const next = { ...round, receivedAt: Date.now() };
    live.messy = next;
    setMessy(next);
    // The invitation card is for a room where no round has been played yet.
    setCardDismissed(true);

    const studio = api();
    const { roundId, phase } = next;
    if (live.swap) {
      if (live.swap.roundId !== roundId) {
        restoreTool(); // that round is gone
      } else if (phase === "playing") {
        window.clearTimeout(live.swapTimer); // still on: keep the eraser
        live.swapTimer = 0;
      }
    }

    // The play area can become known during the countdown or with play
    // itself: the view goes there once, as soon as it is.
    if (next.area && live.fitRound !== roundId && (phase === "countdown" || phase === "playing")) {
      live.fitRound = roundId;
      // Someone may be in the middle of a stroke (or dragging out a shape)
      // when the host starts the round. The view is about to move under
      // their pointer: the same place on the screen is then another place on
      // the page, and the stroke would leap there in one straight line. So
      // the stroke ends here, keeping what was painted (a shape that is
      // still being dragged out is dropped with its preview); the next
      // pen-down starts a new one in the new view.
      studio.abortActiveStroke?.();
      studio.fitViewToRect?.(next.area);
    }

    // A phase can be sent again (the area arriving, a rejoin): only a change
    // of phase does anything below.
    if (prev && prev.roundId === roundId && prev.phase === phase) return;

    if (phase === "countdown" || phase === "playing") {
      showPanel(false); // the round has the screen now
      // ...and so does the canvas: on a phone or tablet the Tools sheet the
      // panel was opened from would otherwise stay over the play area.
      studio.closeTools?.();
      setNotice(null);
    }

    if (phase === "playing" && live.swappedRound !== roundId) {
      live.swappedRound = roundId;
      const size = Number(studio.brushSize) || 24;
      live.swap = { roundId, wasEraser: Boolean(studio.eraserActive), size, roundSize: Math.max(size, ROUND_ERASER_SIZE) };
      studio.activateEraser?.();
      studio.setBrushSize?.((current) => Math.max(Number(current) || 0, ROUND_ERASER_SIZE));
    }

    if (phase === "sweeping") {
      raiseShield(SHIELD_SWEEP_MS);
      restoreTool();
    }

    if (phase === "done" && live.doneRound !== roundId) {
      live.doneRound = roundId;
      const result = next.result || {};
      restoreTool();
      if (result.reload) {
        // The server took the round's ops out and is sending the room again.
        // The undo stacks hold pixels from the round: empty them now, and
        // again when the reload lands (a snapshot could slip in between).
        raiseShield(SHIELD_AFTER_DONE_MS);
        studio.clearUndo?.();
        beginRestore();
      } else {
        live.reloadPending = false;
        lowerShield();
      }
      creditDrops(roundId, Number(result.drops) || 0);
    }
  };

  const onMessyTick = (data) => {
    const cur = live.messy;
    if (!cur || cur.roundId !== data.roundId) return;
    const next = {
      ...cur,
      msLeft: Number.isFinite(data.msLeft) ? data.msLeft : cur.msLeft,
      spots: data.spots || cur.spots,
      scores: Array.isArray(data.scores) ? data.scores : cur.scores,
      receivedAt: Date.now(),
    };
    live.messy = next;
    setMessy(next);
  };

  const onDenied = (data) => {
    const text = DENIED[data.reason] || "The paint bots cannot do that right now.";
    setNotice({ action: data.action || null, reason: data.reason || null, text });
    api().showToast?.(text);
  };

  // Shown every message before the studio's own switch. True means "mine".
  const onMessage = (data) => {
    switch (data?.type) {
      case "connected":
        onConnected();
        return false;
      case "history":
        onHistory();
        return false;
      case "bots_state":
        onBotsState(data);
        return true;
      case "messy_state":
        onMessyState(data.messy);
        return true;
      case "messy_tick":
        onMessyTick(data);
        return true;
      case "bots_denied":
        onDenied(data);
        return true;
      default:
        return false;
    }
  };

  const act = useCallback((action) => {
    setNotice(null);
    send?.(action);
  }, [send]);

  const openPanel = useCallback(() => {
    setNotice(null);
    showPanel(true);
    // Ask for what is true right now: an idle room does not push a fresh
    // bots_state by itself when it is locked or gets a new layer.
    send?.("state");
  }, [send, showPanel]);
  const closePanel = useCallback(() => showPanel(false), [showPanel]);
  const dismissCard = useCallback(() => setCardDismissed(true), []);

  const setDoodle = useCallback((on) => act(on ? "doodle_on" : "doodle_off"), [act]);
  const sendHome = useCallback(() => act("home"), [act]);
  const startMessy = useCallback(() => act("messy_start"), [act]);
  const stopMessy = useCallback(() => act("messy_stop"), [act]);

  const find = (botId) => {
    const studio = api();
    if (studio.hasCursor?.(botId)) {
      studio.focusUser?.(botId);
      return;
    }
    const bot = live.state?.bots.find((b) => b.id === botId);
    studio.showToast?.(`${bot?.name || "That bot"} is resting right now.`);
  };

  // True (and a toast) while a round is live: the undo stacks would bring
  // back pixels the round is about to take away.
  const blockUndo = () => {
    const round = live.messy;
    if (!round || (round.phase !== "playing" && round.phase !== "sweeping")) return false;
    if (Date.now() > round.receivedAt + (Number(round.msLeft) || 0) + ROUND_STALE_MS) return false;
    api().showToast?.("Undo is off during a Messy Bots round.");
    return true;
  };

  // True (and a toast) from a round's countdown to its end: the room refuses
  // fills then (server.js), because the round's mess leaves the history when
  // it ends and a fill made against it would flood a different shape.
  const blockFill = () => {
    const round = live.messy;
    if (!round || (round.phase !== "countdown" && round.phase !== "playing" && round.phase !== "sweeping")) return false;
    if (Date.now() > round.receivedAt + (Number(round.msLeft) || 0) + ROUND_STALE_MS) return false;
    api().showToast?.("Fill is off during a Messy Bots round.");
    return true;
  };

  const list = state?.bots || [];
  return {
    onMessage,
    state,
    messy,
    list,
    available: Boolean(state && (state.allowed || list.length)),
    canManage: Boolean(isHost) && audience === "friends",
    canSendHome: audience === "friends" || Boolean(isHost),
    isPrivate: audience === "friends",
    roundLive: messy?.phase === "playing" || messy?.phase === "sweeping",
    connected: Boolean(connected),
    shield,
    restoring,
    notice,
    panelOpen,
    openPanel,
    closePanel,
    cardDismissed,
    dismissCard,
    setDoodle,
    sendHome,
    startMessy,
    stopMessy,
    find,
    blockUndo,
    blockFill,
  };
}
