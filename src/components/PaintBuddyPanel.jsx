// The "Buddy the bot" panel: the paying owner's way to ask the Jam Pass paint
// buddy for a drawing in their own private room. Every view and every line of
// copy is in specs/buddy.md, section 2.4. The panel shows what the hook
// (hooks/usePaintBuddy) knows; the server decides everything.

import { useEffect, useRef, useState } from "react";
import { AI_BUDDY_CONSENT_VERSION, BUDDY_IDEAS, MAX_BUDDY_PROMPT } from "../data/aiBuddy";
import "./paint-buddy.css";

const CRAYON = "\u{1F58D}";
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

const RESTING = "Buddy is having a rest right now. Try again later.";
// View B: why Buddy cannot draw here (status.reason).
const NOT_HERE = {
  room_kind: "Buddy can't draw in this kind of room. Buddy needs a plain page: one layer, and no coloring sheet, game, animation or mirror mode.",
  locked: "Unlock the canvas so Buddy can draw.",
  muted: "Buddy can't take requests from you in this room right now.",
  resting: RESTING,
};
// View G: the allowance is used up for now (status.limit).
const OUT = {
  monthly: "Buddy has used all of this month's drawings. More arrive at the start of next month.",
  daily: "Buddy has drawn a lot today and needs a rest. Come back tomorrow.",
  cooling: "Buddy is taking a break until tomorrow.",
};
const NETWORK = "Couldn't reach Drawesome. Check your connection and try again.";
// The line above the form for each refusal (the typed idea is kept).
const PROBLEMS = {
  content_blocked: "Buddy can't draw that one. Try a different idea, and leave out names, numbers and links.",
  bad_plan: "Buddy got muddled. Ask again, maybe with a simpler idea.",
  invalid_request: "Type what Buddy should draw, in a few words.",
  busy: "Buddy is already working on a drawing.",
  game_running: "Buddy can draw when the Messy Bots round is over.",
  no_space: "There is no empty space big enough for a drawing. Clear some of the page, or start a fresh room.",
  page_full: "This page is too full for another Buddy drawing. Clear the page, or start a fresh room.",
  locked: NOT_HERE.locked,
  room_kind: NOT_HERE.room_kind,
  muted: NOT_HERE.muted,
  slow_down: "Give Buddy a moment, then ask again.",
  provider_failed: "Buddy couldn't think of a drawing just now. Try again in a minute.",
  not_ready: "Buddy is still getting ready. Try again in a moment.",
  server_restarting: "Buddy is still getting ready. Try again in a moment.",
  cant_draw: "Buddy couldn't start drawing. Try again in a moment.",
  unavailable: RESTING,
  server_busy: RESTING,
  storage_failed: RESTING,
  unauthorized: "Sign in again to ask Buddy.",
  network: NETWORK,
};
// Shown as their own view, not as a line above the form.
const VIEW_CODES = new Set(["monthly_limit", "daily_limit", "cooling_off", "consent_required"]);

function allowanceLine(left) {
  const n = Math.max(0, Math.floor(Number(left) || 0));
  if (n >= 100) return "Buddy has plenty of drawings left this month.";
  if (n >= 20) return `About ${n - (n % 5)} drawings left this month.`;
  return n === 1 ? "About 1 drawing left this month." : `About ${n} drawings left this month.`;
}

function problemText(code) {
  if (!code || VIEW_CODES.has(code)) return null;
  return PROBLEMS[code] || "Buddy couldn't think of a drawing just now. Try again in a minute.";
}

function Consent({ buddy, changed, stale }) {
  const [agreed, setAgreed] = useState(false);
  const turningOn = buddy.busy === "consent";
  const message = problemText(buddy.problem);
  return (
    <div className="paint-buddy-view">
      {changed ? <p className="paint-buddy-strong">Buddy has changed. Please read this again.</p> : null}
      {stale ? <p className="paint-buddy-strong">Reload the page to see what changed.</p> : null}
      <p>
        Buddy is an AI drawing helper. Ask for something simple, like a cat in a hat, and Buddy sketches it on an empty
        part of your page for everyone to colour in.
      </p>
      <h3 className="paint-buddy-heading">For grown-ups</h3>
      <ol className="paint-buddy-list">
        <li>
          What you type is sent to OpenRouter, an AI service, to check it and to plan the drawing. Nothing else is sent:
          no names, no account details, no chat and nothing from your page.
        </li>
        <li>Leave out names, addresses and other personal details.</li>
        <li>
          Drawesome does not keep what you type. It keeps a count of Buddy&apos;s drawings and what they cost to make, so
          the monthly allowance works.
        </li>
        <li>
          Buddy only draws lines. It cannot write, chat or add pictures, and it turns down ideas that are not right for
          children.
        </li>
        <li>
          Buddy is a computer program, so a drawing can come out wobbly or wrong. You can stop Buddy at any time, and
          anyone in the room can send it home.
        </li>
        <li>Buddy is part of your Jam Pass, up to a monthly allowance. There is nothing extra to buy.</li>
      </ol>
      <p>
        <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy</a>
      </p>
      {message ? <p className="paint-buddy-alert" role="alert">{message}</p> : null}
      <label className="paint-buddy-check">
        <input type="checkbox" checked={agreed} onChange={(event) => setAgreed(event.target.checked)} />
        <span>I am the grown-up for this account and I want to turn Buddy on.</span>
      </label>
      <div className="paint-buddy-actions">
        <button
          type="button"
          className="primary-action paint-buddy-wide"
          disabled={!agreed || stale || Boolean(buddy.busy)}
          onClick={buddy.grantConsent}
        >
          {turningOn ? "Turning on..." : "Turn on Buddy"}
        </button>
        <button type="button" className="paint-buddy-wide" onClick={buddy.close}>
          Not now
        </button>
      </div>
    </div>
  );
}

export default function PaintBuddyPanel({ buddy }) {
  const dialogRef = useRef(null);
  const closeRef = useRef(null);
  // The typed idea lives here, so it survives every status change (and a
  // reconnect) while the panel stays open.
  const [idea, setIdea] = useState("");
  const [confirmOff, setConfirmOff] = useState(false);
  const [sawConsentRefusal, setSawConsentRefusal] = useState(false);

  // A real modal: focus moves in, Tab stays in, Escape closes, and focus goes
  // back to whatever opened it (the Ask Buddy button).
  useEffect(() => {
    const opener = document.activeElement;
    closeRef.current?.focus({ preventScroll: true });
    return () => {
      if (opener && typeof opener.focus === "function" && document.contains(opener)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);

  // A view change can remove the focused control (Draw it gives way to the
  // thinking view): keep the keyboard in the panel, so Escape and Tab still work.
  useEffect(() => {
    const dialog = dialogRef.current;
    const active = document.activeElement;
    if (dialog && (!active || active === document.body)) dialog.focus({ preventScroll: true });
  });

  // A 400 consent_required means the stored consent is for an older version.
  // Once Buddy is turned on again, a later "Turn off" is not a change.
  const consented = buddy.status?.consented === true;
  useEffect(() => {
    if (buddy.problem === "consent_required") setSawConsentRefusal(true);
    else if (consented) setSawConsentRefusal(false);
  }, [buddy.problem, consented]);

  const onKeyDown = (event) => {
    // While the panel is open the keyboard belongs to it: the studio's own
    // shortcuts listen on the window and would act behind the panel.
    event.stopPropagation();
    if (event.key === "Escape") {
      buddy.close();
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

  const { status, live, busy } = buddy;
  const message = problemText(buddy.problem);
  let body;
  let view;

  // Consent can be withdrawn from every view where it is on, not only the ask view: a used-up
  // allowance, a rest or a drawing in progress must not hide the way to turn Buddy off.
  const turnOff = confirmOff ? (
    <div className="paint-buddy-confirm">
      <p>Turn off Buddy for this account? You can turn it on again any time.</p>
      <div className="paint-buddy-actions paint-buddy-actions-row">
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={async () => {
            await buddy.revokeConsent();
            setConfirmOff(false);
          }}
        >
          Turn off
        </button>
        <button type="button" onClick={() => setConfirmOff(false)}>Keep on</button>
      </div>
    </div>
  ) : (
    <button type="button" className="paint-buddy-link" onClick={() => setConfirmOff(true)}>
      Turn off Buddy
    </button>
  );

  if (!status) {
    view = buddy.checkFailed ? "check-failed" : "checking";
    body = buddy.checkFailed ? (
      <div className="paint-buddy-view">
        <p role="alert">Could not check on Buddy.</p>
        <button type="button" className="paint-buddy-wide" onClick={buddy.refresh}>Try again</button>
      </div>
    ) : (
      <p className="paint-buddy-status" role="status">Checking on Buddy...</p>
    );
  } else if (busy === "thinking" || live.phase === "thinking") {
    view = "thinking";
    body = (
      <div className="paint-buddy-view paint-buddy-thinking" role="status">
        <span className="paint-buddy-glyph" aria-hidden="true">{CRAYON}</span>
        <p className="paint-buddy-strong">Buddy is thinking about your drawing...</p>
        <p>This takes a few seconds.</p>
      </div>
    );
  } else if (live.phase === "drawing") {
    view = "drawing";
    body = (
      <div className="paint-buddy-view">
        <p className="paint-buddy-strong" role="status">Buddy is drawing...</p>
        {message ? <p className="paint-buddy-alert" role="alert">{message}</p> : null}
        <div className="paint-buddy-actions">
          <button type="button" className="primary-action paint-buddy-wide" onClick={buddy.showMe} disabled={!live.area}>
            Show me
          </button>
          <button type="button" className="paint-buddy-wide" onClick={buddy.stop} disabled={Boolean(busy)}>
            Stop drawing
          </button>
        </div>
        {status.consented ? turnOff : null}
      </div>
    );
  } else if (!status.available) {
    view = "not-here";
    body = (
      <div className="paint-buddy-view">
        <p className="paint-buddy-strong">{NOT_HERE[status.reason] || RESTING}</p>
        {status.consented ? turnOff : null}
      </div>
    );
  } else if (!status.consented) {
    view = "consent";
    const stale = Boolean(status.consentVersion) && status.consentVersion !== AI_BUDDY_CONSENT_VERSION;
    body = <Consent buddy={buddy} changed={sawConsentRefusal} stale={stale} />;
  } else if (status.limit || Number(status.left) <= 0) {
    view = "out";
    body = (
      <div className="paint-buddy-view">
        <p className="paint-buddy-strong">{OUT[status.limit] || OUT.monthly}</p>
        {turnOff}
      </div>
    );
  } else {
    view = "ask";
    const ready = idea.trim().length > 0;
    body = (
      <div className="paint-buddy-view">
        {message ? <p className="paint-buddy-alert" role="alert">{message}</p> : null}
        <form
          className="paint-buddy-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (ready) buddy.ask(idea);
          }}
        >
          <label htmlFor="paint-buddy-idea" className="paint-buddy-label">What should Buddy draw?</label>
          <input
            id="paint-buddy-idea"
            className="paint-buddy-input"
            type="text"
            value={idea}
            maxLength={MAX_BUDDY_PROMPT}
            placeholder="a cat in a hat"
            enterKeyHint="go"
            autoComplete="off"
            onChange={(event) => setIdea(event.target.value)}
          />
          <div className="paint-buddy-chips" role="group" aria-label="Ideas to try">
            {BUDDY_IDEAS.map((chip) => (
              <button key={chip} type="button" className="paint-buddy-chip" onClick={() => setIdea(chip)}>
                {chip}
              </button>
            ))}
          </div>
          <button type="submit" className="primary-action paint-buddy-wide" disabled={!ready}>
            Draw it
          </button>
        </form>
        <p>Buddy draws outlines on an empty part of the page. Then it&apos;s your turn to colour them in.</p>
        <p className="paint-buddy-small">
          Your idea is sent to OpenRouter to plan the drawing. Leave out names and personal details.
        </p>
        <p className="paint-buddy-strong">{allowanceLine(status.left)}</p>
        {turnOff}
      </div>
    );
  }

  // Each view starts at its top: the panel scrolls on a phone, and a new view opened at the old
  // offset hid the title row and Close (or started the consent text half way down).
  const viewRef = useRef(null);
  useEffect(() => {
    if (viewRef.current !== null && viewRef.current !== view && dialogRef.current) dialogRef.current.scrollTop = 0;
    viewRef.current = view;
  });

  return (
    <div className="modal-backdrop" role="presentation" onClick={buddy.close}>
      <section
        ref={dialogRef}
        className="studio-modal paint-buddy"
        role="dialog"
        aria-modal="true"
        aria-labelledby="paint-buddy-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="modal-title-row">
          <h2 id="paint-buddy-title">Buddy the bot</h2>
          <button ref={closeRef} type="button" onClick={buddy.close}>Close</button>
        </div>
        {body}
      </section>
    </div>
  );
}
