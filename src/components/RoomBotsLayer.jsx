// Everything the paint bots put over the canvas: the Messy Bots start card,
// the countdown and round HUD, the end card, and the shield that keeps the
// canvas still while the picture is put back. Rendered inside .canvas-paper.
// The Paint bots panel is a real modal, so it goes to document.body through a
// portal (a modal inside .canvas-paper could not be scrolled with a finger).
//
// Pure presentation: the server owns the round and its clock. The HUD only
// ticks its own display from the milliseconds-left the server sent, never
// from a timestamp, so a device with a wrong clock still counts down right.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import BotsPanel from "./BotsPanel";
import "./room-bots.css";

const ROBOT = "\u{1F916}";
const SPONGE = "\u{1F9FD}";
const SPARKLES = "✨";

const STOPPED_LINES = {
  host: "The host stopped the round.",
  changed: "This room changed, so the round ended.",
  no_room: "There was not enough empty space for a mess.",
  empty: "Everyone left.",
  full: "This room is full of paint.",
  paused: "The paint bots are having a rest right now.",
};

// A round that stopped for one of these would stop the same way again in
// this room: the end card offers a fresh room instead of "Play again".
const FRESH_ROOM_REASONS = new Set(["no_room", "full"]);
const PLAY_PATH = "/play/messy-bots";

// "Play again" waits out the server's short pause between rounds, so the
// button never answers with a refusal.
const PLAY_AGAIN_AFTER_MS = 5500;

function spotWord(count) {
  return count === 1 ? "spot" : "spots";
}

function clockText(ms) {
  const secs = Math.ceil(ms / 1000);
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

// Milliseconds left in the round's current phase, by this device's own
// stopwatch since the message arrived.
function useMsLeft(messy) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, []);
  const elapsed = Math.max(0, now - messy.receivedAt);
  return Math.max(0, (Number(messy.msLeft) || 0) - elapsed);
}

// Keys pressed inside a card or on the HUD's button. Escape puts a card away.
// Space, Enter and Tab are kept from the studio's window shortcuts (Space
// pans the canvas there, Tab opens the tools), so they press the focused
// button and move the focus as they do everywhere else.
function cardKeys(onEscape) {
  return (event) => {
    if (event.key === "Escape" && onEscape) {
      event.stopPropagation();
      onEscape();
    } else if (event.key === " " || event.key === "Enter" || event.key === "Tab") {
      event.stopPropagation();
    }
  };
}

const isTyping = (el) => Boolean(el) && (/^(input|textarea|select)$/i.test(el.tagName) || el.isContentEditable);
const inModal = (el) => Boolean(el) && typeof el.closest === "function" && Boolean(el.closest('[aria-modal="true"]'));

// A card takes the keyboard when it appears, so Tab reaches its buttons and
// Escape puts it away. The card itself is focused, not a button: a key that
// was already on its way down (Space held to pan, Enter) presses nothing.
// Someone typing (the chat box, a name field) or working in another dialog
// keeps their focus. The card is not a modal (the canvas around it stays
// usable), so Tab can walk on out of it; Escape still puts the card away
// from wherever the focus then is, except from a text field or a modal.
function useCardFocus(onEscape) {
  const ref = useRef(null);
  const escapeRef = useRef(onEscape);
  escapeRef.current = onEscape;
  useEffect(() => {
    const card = ref.current;
    const active = document.activeElement;
    if (card && !isTyping(active) && !inModal(active)) {
      try {
        card.focus({ preventScroll: true });
      } catch {
        card.focus();
      }
    }
    // Keys from inside the card never get here (cardKeys stops them).
    const onKey = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (isTyping(event.target) || inModal(event.target) || document.querySelector('[aria-modal="true"]')) return;
      escapeRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return ref;
}

function scoreLabel(row, myId) {
  if (row.bot) return `${row.name} (helper)`;
  if (row.id && row.id === myId) return "You";
  return row.name || "A painter";
}

function MessyHud({ messy, myId, isHost, onStop }) {
  const left = useMsLeft(messy);
  const { phase } = messy;
  const stopRef = useRef(null);

  // The studio's own Tab shortcut opens the brush menu whenever the focus is
  // not on a button or a link, and when play begins the focus is on the page
  // itself (the start card that held it is gone): Tab never reached Stop.
  // While the host's Stop button is up, a Tab pressed from there lands on it.
  // The button is not focused by itself: Space pans the canvas, and a player
  // who holds it must not stop the round for everyone.
  useEffect(() => {
    if (!isHost || phase !== "playing") return undefined;
    const onKey = (event) => {
      if (event.key !== "Tab" || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      const { target } = event;
      const tag = String(target?.tagName || "").toLowerCase();
      if (tag === "button" || tag === "a" || isTyping(target) || inModal(target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const stop = stopRef.current;
      if (!stop) return;
      event.preventDefault();
      event.stopPropagation(); // the studio listens on the window
      stop.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isHost, phase]);

  if (phase === "countdown") {
    return (
      <div className="rb-hud is-countdown" role="group" aria-label="Messy Bots">
        <strong className="rb-hud-line">{SPONGE} Messy Bots starts in {Math.max(1, Math.ceil(left / 1000))}</strong>
        <span className="rb-hud-sub" aria-live="polite">Rub out the mess with the eraser!</span>
        <span className="rb-hud-turn">Turn your phone upright for a bigger game.</span>
      </div>
    );
  }

  if (phase === "sweeping") {
    return (
      <div className="rb-hud is-sweeping" role="group" aria-label="Messy Bots">
        <strong className="rb-hud-line" aria-live="polite">Time! The bots are sweeping up...</strong>
      </div>
    );
  }

  const total = Number(messy.spots?.total) || 0;
  const spotsLeft = Number(messy.spots?.left) || 0;
  const pct = total > 0 ? Math.round((spotsLeft / total) * 100) : 100;
  const rows = Array.isArray(messy.scores) ? messy.scores : [];
  // "You" leads, then the other people in the server's order, then the helper.
  const mine = rows.filter((row) => !row.bot && row.id && row.id === myId);
  const others = rows.filter((row) => !mine.includes(row));
  const chips = [...mine, ...others];
  const urgent = left <= 10000;

  return (
    <div className={`rb-hud is-playing${urgent ? " is-urgent" : ""}`} role="group" aria-label="Messy Bots round">
      <div className="rb-hud-row">
        <strong className="rb-hud-title">Messy Bots</strong>
        <span className="rb-hud-clock" aria-label={`${Math.ceil(left / 1000)} seconds left`}>{clockText(left)}</span>
        <div
          className="rb-bar"
          role="progressbar"
          aria-label="Mess left"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <span className="rb-bar-fill" style={{ transform: `scaleX(${pct / 100})` }} />
          <span className="rb-bar-text">Mess left {pct}%</span>
        </div>
        {isHost ? (
          <button ref={stopRef} type="button" className="rb-hud-stop" onClick={onStop} onKeyDown={cardKeys(null)} title="Stop this round for everyone">
            Stop
          </button>
        ) : null}
      </div>
      {total === 0 ? (
        <span className="rb-hud-sub" aria-live="polite">The bots are getting messy...</span>
      ) : (
        <div className="rb-chips">
          {chips.map((row, index) => (
            <span
              key={row.bot ? "helper" : row.id || `gone-${index}`}
              className={`rb-chip${row.bot ? " is-bot" : ""}${mine.includes(row) ? " is-me" : ""}`}
            >
              <span className="rb-chip-dot" style={{ background: row.color || "#64748b" }} aria-hidden="true" />
              <span className="rb-chip-name">{scoreLabel(row, myId)}</span>
              <span className="rb-chip-count">{row.count || 0}</span>
            </span>
          ))}
          {chips.length > 3 ? <span className="rb-chip rb-chip-more">+{chips.length - 3}</span> : null}
        </div>
      )}
    </div>
  );
}

function StartCard({ isHost, solo, roomId, connected, onStart, onDismiss }) {
  const signInHref = `/signup?mode=login&return=${encodeURIComponent(`/join/${roomId}`)}`;
  const cardRef = useCardFocus(onDismiss);
  return (
    <div className="rb-card-wrap">
      <section
        ref={cardRef}
        tabIndex={-1}
        className="rb-card rb-start"
        role="dialog"
        aria-labelledby="rb-start-title"
        onKeyDown={cardKeys(onDismiss)}
      >
        <h2 id="rb-start-title"><span aria-hidden="true">{SPONGE}</span> Messy Bots</h2>
        <p>
          Two paint bots are about to scribble on the empty space. Grab the eraser and rub out the mess before the
          timer runs out. A helper bot cleans up too.
        </p>
        <p className="rb-fine">Nothing you rub out is lost. When the round ends, your picture comes back.</p>
        {solo ? (
          <p className="rb-fine">
            You are playing on your own. <a href={signInHref}>Sign in</a> to invite friends.
          </p>
        ) : null}
        {isHost ? null : <p className="rb-wait">Waiting for the host to start...</p>}
        <div className="rb-card-actions">
          {isHost ? (
            <button type="button" className="primary-action" onClick={onStart} disabled={!connected}>
              Start the round
            </button>
          ) : null}
          <button type="button" onClick={onDismiss}>Not now</button>
        </div>
      </section>
    </div>
  );
}

// A short burst of paper bits on a win. Positions are fixed, so every screen
// shows the same burst; skipped entirely for people who ask for less motion.
const CONFETTI = [
  [-150, -70, "#e7472d"], [-110, -120, "#ff9f1c"], [-70, -150, "#22b07a"], [-30, -170, "#3d8bf2"],
  [20, -175, "#ff5fa2"], [65, -150, "#8f5bf0"], [105, -120, "#a4dd3c"], [150, -75, "#4fd4e6"],
  [-170, -10, "#3d8bf2"], [170, -15, "#e7472d"], [-125, 40, "#ff5fa2"], [125, 35, "#22b07a"],
];

function wantsLessMotion() {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

function EndCard({ messy, myId, isHost, connected, restoring, onAgain, onDone }) {
  const left = useMsLeft(messy);
  const [calm] = useState(wantsLessMotion);
  const cardRef = useCardFocus(onDone);
  const result = messy.result || {};
  const pct = Math.max(0, Math.min(100, Math.round(Number(result.cleanedPct) || 0)));
  const { outcome } = result;

  let icon = null;
  let title = "Round stopped";
  let line = STOPPED_LINES[result.reason] || "The round ended early.";
  if (outcome === "win") {
    icon = SPARKLES;
    title = "Sparkling clean!";
    line = `You rubbed out ${pct}% of the mess.`;
  } else if (outcome === "close") {
    icon = SPONGE;
    title = "So close!";
    line = `You rubbed out ${pct}% of the mess.`;
  } else if (outcome === "loss") {
    title = "The mess won this time";
    line = `You rubbed out ${pct}% of the mess. Try again?`;
  }

  const rows = Array.isArray(messy.scores) ? messy.scores : [];
  const played = (Number(messy.spots?.total) || 0) > 0;
  const people = played ? rows.filter((row) => !row.bot) : [];
  const helper = played ? rows.find((row) => row.bot && row.count > 0) : null;
  const drops = Number(result.drops) || 0;
  // No room for a mess here, or the room is full of paint: playing again in
  // this room would end the same way, so the way on is a fresh room.
  const freshRoom = outcome === "stopped" && FRESH_ROOM_REASONS.has(result.reason);
  // The server leaves a few seconds between rounds; the button waits them out.
  const totalMs = Number(messy.totalMs) || 0;
  const tooSoon = totalMs >= PLAY_AGAIN_AFTER_MS + 1000 && totalMs - left < PLAY_AGAIN_AFTER_MS;

  return (
    <div className="rb-card-wrap">
      <section
        ref={cardRef}
        tabIndex={-1}
        className={`rb-card rb-end is-${outcome || "stopped"}`}
        role="dialog"
        aria-labelledby="rb-end-title"
        onKeyDown={cardKeys(onDone)}
      >
        {outcome === "win" && !calm ? (
          <div className="rb-confetti" aria-hidden="true">
            {CONFETTI.map(([x, y, color], index) => (
              <i key={index} style={{ "--rb-x": `${x}px`, "--rb-y": `${y}px`, background: color, animationDelay: `${(index % 4) * 40}ms` }} />
            ))}
          </div>
        ) : null}
        <h2 id="rb-end-title">
          {icon ? <span aria-hidden="true">{icon} </span> : null}
          {title}
        </h2>
        <p>{line}</p>
        {people.length || helper ? (
          <ol className="rb-rows">
            {people.map((row, index) => (
              <li key={row.id || `gone-${index}`} className={row.id && row.id === myId ? "is-me" : undefined}>
                <span className="rb-row-rank">{index + 1}.</span>
                <span className="rb-row-name">{scoreLabel(row, myId)}</span>
                <span className="rb-row-count">{row.count || 0} {spotWord(row.count || 0)}</span>
              </li>
            ))}
            {helper ? (
              <li className="is-bot">
                <span className="rb-row-rank" aria-hidden="true">{ROBOT}</span>
                <span className="rb-row-name">{scoreLabel(helper, myId)}</span>
                <span className="rb-row-count">{helper.count} {spotWord(helper.count)}</span>
              </li>
            ) : null}
          </ol>
        ) : null}
        {drops > 0 ? <p className="rb-drops">+{drops} play {drops === 1 ? "Drop" : "Drops"}</p> : null}
        {/* A room with thousands of strokes takes a while to repaint, and the
            canvas takes no new stroke until it has: say so while it lasts. */}
        <p className="rb-fine" aria-live="polite">
          {restoring ? "Putting your picture back. You can paint again in a moment." : "Your picture is back the way it was."}
        </p>
        <div className="rb-card-actions">
          {freshRoom ? (
            <a className="button-link primary-action" href={PLAY_PATH}>Open a fresh room</a>
          ) : isHost ? (
            <button type="button" className="primary-action" onClick={onAgain} disabled={!connected || tooSoon}>
              Play again
            </button>
          ) : null}
          <button type="button" onClick={onDone}>Done</button>
        </div>
      </section>
    </div>
  );
}

export function BotRosterRows({ bots, onFind }) {
  if (!Array.isArray(bots) || !bots.length) return null;
  return (
    <div className="rb-roster" role="group" aria-label="Paint bots, not people">
      <span className="rb-roster-head">Paint bots (not people)</span>
      {bots.map((bot) => (
        <span key={bot.id} className="mp-participant-row">
          <button
            type="button"
            className="mp-participant rb-roster-bot"
            onClick={() => onFind(bot.id)}
            title={`Find ${bot.name} on the canvas`}
          >
            <span className="mp-participant-dot rb-roster-dot" style={{ background: bot.color }} aria-hidden="true">
              {ROBOT}
            </span>
            <span className="mp-participant-name">{bot.name}</span>
          </button>
        </span>
      ))}
    </div>
  );
}

export default function RoomBotsLayer({ bots, myId, isHost, roomId, ready }) {
  // "Done" puts one round's result away for this person; the next round's
  // result shows again.
  const [closedRound, setClosedRound] = useState(null);
  const { state, messy } = bots;
  const phase = messy?.phase || null;
  const showStart = ready && Boolean(state?.invite) && !bots.cardDismissed && !messy;
  const showEnd = ready && phase === "done" && Boolean(messy.result) && closedRound !== messy.roundId;
  const showHud = phase === "countdown" || phase === "playing" || phase === "sweeping";

  return (
    <>
      {/* Transparent, above the drawing canvas and under the cards: it takes
          the touches while the picture is being put back, so no stroke, fill
          or pinch can start half way through the reload. */}
      {bots.shield ? <div className="rb-shield" aria-hidden="true" /> : null}
      {showHud ? <MessyHud messy={messy} myId={myId} isHost={isHost} onStop={bots.stopMessy} /> : null}
      {showStart ? (
        <StartCard
          isHost={isHost}
          solo={Boolean(state.solo)}
          roomId={roomId}
          connected={bots.connected}
          onStart={bots.startMessy}
          onDismiss={bots.dismissCard}
        />
      ) : null}
      {showEnd ? (
        <EndCard
          key={messy.roundId}
          messy={messy}
          myId={myId}
          isHost={isHost}
          connected={bots.connected}
          restoring={Boolean(bots.restoring)}
          onAgain={bots.startMessy}
          onDone={() => setClosedRound(messy.roundId)}
        />
      ) : null}
      {bots.panelOpen ? createPortal(<BotsPanel bots={bots} onClose={bots.closePanel} />, document.body) : null}
    </>
  );
}
