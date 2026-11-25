// The Paint bots panel: who the bots are, whether they may doodle in this
// room, and the way into a Messy Bots round. What it shows depends on the
// room and on who is looking: a private room's host gets the switch and the
// game button, another member of a private room can only send the bots home,
// and a featured public room just explains what the bots do there.
//
// The server decides everything; the panel shows the last `bots_state` and
// sends one of the `bots` actions. A refusal comes back as a toast and as a
// line in the panel, and the panel stays open.

import { useEffect, useRef } from "react";

const ROBOT = "\u{1F916}";
const PLAY_PATH = "/play/messy-bots";
const RESTING = "The paint bots are having a rest right now.";

// Why the game button is switched off (bots_state.playWhy).
const PLAY_REASONS = {
  too_big: { text: "This picture is too big for a messy round. Play in a fresh room instead.", fresh: true },
  locked: { text: "Unlock the canvas to play.", fresh: false },
  room_kind: { text: "Messy Bots needs a plain drawing room. Play in a fresh room instead.", fresh: true },
};

// Why doodle is on and no bot is drawing (bots_state.restWhy). An older
// server sends no reason: the first line is the one it always meant.
const REST_LINES = {
  full: "The bots are resting. There is no empty space left on this page.",
  quiet: "The bots are resting for a little while.",
  budget: "The bots are resting. They have doodled all they may on this page.",
  busy: "The paint bots are busy in other rooms right now. They will come here as soon as they can.",
  share: "The paint bots are already in two of your other rooms. They will come here when you close one.",
};

// Refusals that a fresh room gets round.
const FRESH_NOTICE = new Set(["no_room", "too_big"]);

// Why the doodle switch cannot be turned on (bots_state.why).
const DOODLE_REASONS = {
  locked: "Unlock the canvas first.",
  room_kind: "Paint bots cannot come into this kind of room.",
};

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function BotsPanel({ bots, onClose }) {
  const dialogRef = useRef(null);
  const closeRef = useRef(null);

  // A real modal: focus moves in, Tab stays in, Escape closes, and focus goes
  // back to whatever opened it (the Paint bots button).
  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus();
    return () => {
      if (opener && typeof opener.focus === "function" && document.contains(opener)) {
        opener.focus();
      }
    };
  }, []);

  const onKeyDown = (event) => {
    // While the panel is open the keyboard belongs to it: the studio's own
    // shortcuts (Space pans, B picks the brush, Backspace the eraser) listen on
    // the window and would otherwise act behind the panel, and Space would
    // never press the focused button.
    event.stopPropagation();
    if (event.key === "Escape") {
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const items = Array.from(dialogRef.current?.querySelectorAll(FOCUSABLE) || []);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const { state, messy, connected } = bots;
  const off = !connected || !state;
  const present = state?.bots || [];
  const names = present.map((bot) => bot.name).join(", ");
  const hereLine = present.length ? <p className="rb-panel-here">In this room now: {names}.</p> : null;
  const roundOn = messy?.phase === "countdown" || messy?.phase === "playing" || messy?.phase === "sweeping";
  const resting = state?.why === "paused" || state?.why === "off";

  let body = null;
  if (!state) {
    body = null; // nothing is known yet: only the "Reconnecting..." line below
  } else if (resting) {
    body = <p className="rb-panel-text">{RESTING}</p>;
  } else if (bots.canManage) {
    const doodleWhy = !state.allowed && !state.doodle ? DOODLE_REASONS[state.why] || null : null;
    const playWhy = roundOn
      ? { text: "A round is running.", fresh: false }
      : state.canPlay
        ? null
        : PLAY_REASONS[state.playWhy] || { text: RESTING, fresh: false };
    body = (
      <>
        <div className="rb-switch">
          <div className="rb-switch-text">
            <strong id="rb-doodle-label">Let paint bots doodle here</strong>
            <p id="rb-doodle-help">Up to three bots draw small doodles on empty space while someone is in the room.</p>
          </div>
          <button
            type="button"
            className={`rb-toggle${state.doodle ? " is-on" : ""}`}
            aria-pressed={Boolean(state.doodle)}
            aria-labelledby="rb-doodle-label"
            aria-describedby="rb-doodle-help"
            disabled={off || Boolean(doodleWhy)}
            onClick={() => bots.setDoodle(!state.doodle)}
          >
            {state.doodle ? "On" : "Off"}
          </button>
        </div>
        {doodleWhy ? <p className="rb-panel-why">{doodleWhy}</p> : null}
        {hereLine}
        {state.doodle && state.resting ? (
          <p className="rb-panel-text">{REST_LINES[state.restWhy] || REST_LINES.full}</p>
        ) : null}
        {state.doodle || present.length ? (
          <button type="button" className="rb-panel-wide" disabled={off} onClick={bots.sendHome}>
            Send the bots home
          </button>
        ) : null}
        <div className="rb-game">
          <button
            type="button"
            className="primary-action rb-panel-wide"
            disabled={off || Boolean(playWhy)}
            onClick={bots.startMessy}
          >
            Play Messy Bots
          </button>
          <p className="rb-panel-help">Two bots make a mess. You rub it out. 60 seconds.</p>
          {playWhy ? (
            <p className="rb-panel-why">
              {playWhy.text}
              {playWhy.fresh ? (
                <>
                  {" "}
                  <a className="button-link rb-fresh" href={PLAY_PATH}>Open a fresh room</a>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
      </>
    );
  } else if (bots.isPrivate) {
    const stoppable = present.some((bot) => bot.role === "doodle" || bot.role === "painter");
    body = (
      <>
        <p className="rb-panel-text">Only the host can call the bots or start a game.</p>
        {hereLine}
        {stoppable ? (
          <button type="button" className="rb-panel-wide" disabled={off} onClick={bots.sendHome}>
            Send the bots home
          </button>
        ) : null}
      </>
    );
  } else if (state.allowed) {
    body = (
      <>
        <p className="rb-panel-text">
          Paint bots sometimes doodle in this room when it is quiet. They are never counted as people here.
        </p>
        {bots.canSendHome && present.length ? (
          <button type="button" className="rb-panel-wide" disabled={off} onClick={bots.sendHome}>
            Send the bots home
          </button>
        ) : null}
        <a className="button-link primary-action rb-panel-wide" href={PLAY_PATH}>Play Messy Bots in your own room</a>
      </>
    );
  } else {
    body = <p className="rb-panel-text">{RESTING}</p>;
  }

  return (
    <div
      className="modal-backdrop rb-panel-backdrop"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        className="studio-modal rb-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="rb-panel-title"
        onKeyDown={onKeyDown}
      >
        <div className="rb-panel-head">
          <h2 id="rb-panel-title"><span aria-hidden="true">{ROBOT}</span> Paint bots</h2>
          <button ref={closeRef} type="button" onClick={onClose}>Close</button>
        </div>
        <p className="rb-panel-intro">
          Pip, Fern, Momo and Zed are Drawesome&apos;s paint bots. They are computer helpers, not people. They never
          chat, and they only draw on empty parts of the page.
        </p>
        {body}
        {off ? <p className="rb-panel-status" role="status">Reconnecting...</p> : null}
        {bots.notice ? (
          <p className="rb-panel-notice" role="status">
            {bots.notice.text}
            {FRESH_NOTICE.has(bots.notice.reason) ? (
              <>
                {" "}
                <a className="button-link rb-fresh" href={PLAY_PATH}>Open a fresh room</a>
              </>
            ) : null}
          </p>
        ) : null}
      </section>
    </div>
  );
}
