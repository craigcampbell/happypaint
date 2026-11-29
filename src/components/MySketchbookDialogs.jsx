// Small dialogs shared by the sketchbook viewer (/ist) and the owner page (/me/sketchbook):
// "Draw on this page" (docs/specs/sketchbook.md 3.7, 13), "Report", and a plain confirm.
// They use the studio's modal-backdrop / studio-modal classes (z-index 200).
import { useEffect, useRef, useState } from "react";

function useDialog(onClose) {
  const panelRef = useRef(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const previous = document.activeElement;
    const first = panelRef.current?.querySelector("button, input, textarea, select, a[href]");
    first?.focus();
    const onKey = (event) => { if (event.key === "Escape") closeRef.current?.(); };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (previous && typeof previous.focus === "function") previous.focus();
    };
  }, []);
  return panelRef;
}

export function SketchDialog({ title, children, onClose, className = "", labelId }) {
  const panelRef = useDialog(onClose);
  const id = labelId || `msb-dialog-${title.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="modal-backdrop msb-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div ref={panelRef} className={`studio-modal msb-modal ${className}`} role="dialog" aria-modal="true" aria-labelledby={id}>
        <div className="msb-modal-head">
          <h2 id={id}>{title}</h2>
          <button type="button" className="msb-icon-button" aria-label="Close" onClick={onClose}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}

// Create the room with the existing POST /api/rooms (no title, so no page text reaches a
// room list), then open it with the page id in history state; the studio stamps the page.
export function DrawDialog({ pageId, canPublic, token, onNavigate, onClose }) {
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const open = async (audience) => {
    if (busy) return;
    setBusy(audience);
    setError("");
    try {
      const res = await fetch("/api/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ audience }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.error === "board_limit") throw new Error("board_limit");
      if (res.status === 401) throw new Error("signin");
      if (!res.ok || !data.code) throw new Error("room");
      onNavigate(`/join/${data.code}`, { sketchbookPage: pageId });
    } catch (err) {
      setError(err.message === "board_limit"
        ? "board_limit"
        : err.message === "signin" ? "Please sign in again, then try once more." : "That room couldn’t be opened. Please try again.");
      setBusy("");
    }
  };
  return (
    <SketchDialog title="Draw on this page" onClose={onClose}>
      <p className="msb-modal-lead">Your page becomes the start of a new room. The page in your sketchbook stays just as it is.</p>
      <div className="msb-draw-choices">
        <button type="button" className="msb-choice" disabled={Boolean(busy)} onClick={() => open("friends")}>
          <span className="msb-choice-icon" aria-hidden="true">🔒</span>
          <span><strong>{busy === "friends" ? "Opening…" : "Private room"}</strong><span>You and people you invite.</span></span>
        </button>
        <button type="button" className="msb-choice" disabled={Boolean(busy) || !canPublic} onClick={() => open("kid_safe")}>
          <span className="msb-choice-icon" aria-hidden="true">🌍</span>
          <span><strong>{busy === "kid_safe" ? "Opening…" : "Public room"}</strong>
            <span>{canPublic ? "Anyone can join and draw with you." : "Public rooms are for pages that passed the check."}</span></span>
        </button>
      </div>
      {error === "board_limit"
        ? <p className="msb-error" role="alert">You’ve reached your board limit. <a href="/me#studio-boards-title" onClick={(e) => { e.preventDefault(); onNavigate("/me#studio-boards-title"); }}>See your boards</a></p>
        : error ? <p className="msb-error" role="alert">{error}</p> : null}
    </SketchDialog>
  );
}

export function ReportDialog({ title = "Report this page", lead, onSend, onClose }) {
  const [reason, setReason] = useState("");
  const [state, setState] = useState("idle"); // idle | sending | sent | error
  const send = async (event) => {
    event.preventDefault();
    setState("sending");
    const ok = await onSend(reason.trim().slice(0, 200));
    setState(ok ? "sent" : "error");
  };
  return (
    <SketchDialog title={title} onClose={onClose}>
      {state === "sent" ? (
        <>
          <p className="msb-modal-lead" role="status">Thanks, a moderator will take a look.</p>
          <button type="button" className="msb-button" onClick={onClose}>Done</button>
        </>
      ) : (
        <form onSubmit={send} className="msb-report-form">
          <p className="msb-modal-lead">{lead || "Tell us what’s wrong (you can leave this empty)."}</p>
          <label className="msb-field">
            <span>What’s wrong? <em>(optional)</em></span>
            <textarea value={reason} maxLength={200} rows={3} onChange={(e) => setReason(e.target.value)} />
          </label>
          {state === "error" ? <p className="msb-error" role="alert">That didn’t send. Please try again in a little while.</p> : null}
          <div className="msb-modal-actions">
            <button type="button" className="msb-button is-quiet" onClick={onClose}>Cancel</button>
            <button type="submit" className="msb-button is-loud" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Send report"}</button>
          </div>
        </form>
      )}
    </SketchDialog>
  );
}

export function ConfirmDialog({ title, children, confirmLabel = "Yes", cancelLabel = "Cancel", danger = false, onConfirm, onClose, busy = false }) {
  return (
    <SketchDialog title={title} onClose={onClose}>
      <div className="msb-modal-lead">{children}</div>
      <div className="msb-modal-actions">
        <button type="button" className="msb-button is-quiet" onClick={onClose}>{cancelLabel}</button>
        <button type="button" className={`msb-button ${danger ? "is-danger" : "is-loud"}`} disabled={busy} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </SketchDialog>
  );
}
