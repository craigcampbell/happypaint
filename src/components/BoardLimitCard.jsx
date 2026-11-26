// The studio's "your boards are full" card (docs/specs/site.md 2.4). Shown when
// the server refuses a join with room_blocked reason "board_limit" (a typed code,
// an old invite link, a link from another page), when "Create a private room"
// finds the boards full before leaving the room, and when the Rooms panel's
// Create answers 409 board_limit.
//
// It says what is true: nothing has been deleted, and a board you're finished
// with can be deleted in My studio. The Jam Pass sentence is a fact plus a link
// to information, only on the free plan and only while Jam Pass can actually be
// bought (/api/billing/config configured: true). It never asks a child to buy
// anything or to get a grown-up to.
//
// Props:
//   info       { owned, limit, plan } from the server
//   code       the room that was refused (for the "Room {code} is empty now" variant)
//   fromLink   true when a link or a typed code was refused, false when the studio
//              itself was starting a new board
//   onMyStudio, onPublicRoom, onDrawAlone   the three ways forward
//   onClose    null when there is no room behind the card to go back to

import { useEffect, useRef, useState } from "react";

export default function BoardLimitCard({ info, code, fromLink, onMyStudio, onPublicRoom, onDrawAlone, onClose = null }) {
  const [billing, setBilling] = useState(null);
  const first = useRef(null);
  const owned = Number(info?.owned) || 0;
  const limit = Number(info?.limit) || 0;
  const pass = info?.plan === "jam_pass";

  useEffect(() => {
    let active = true;
    fetch("/api/billing/config", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((value) => { if (active) setBilling(value); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  useEffect(() => {
    first.current?.focus();
  }, []);

  useEffect(() => {
    if (!onClose) return undefined;
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const planWord = pass ? "Jam Pass" : "free";
  const keeps = pass ? "A Jam Pass keeps" : "Free accounts keep";
  let title;
  let lead;
  if (fromLink && code) {
    title = `Room ${code} is empty now`;
    lead = owned > limit
      ? `Opening it would start a new board. ${keeps} ${limit} at a time, and you have ${owned}. Nothing has been deleted.`
      : `Opening it would start a new board, and your ${limit} ${planWord} boards are full. Nothing has been deleted.`;
  } else {
    title = "Your boards are full";
    lead = `${keeps} ${limit} boards at a time, and you have ${owned}. Nothing has been deleted.`;
  }
  const passBoards = billing?.boards?.pass;
  const showPass = !pass && billing?.configured === true && billing?.boards;

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose || undefined}>
      <section className="studio-modal board-limit-card" role="dialog" aria-modal="true" aria-labelledby="board-limit-title"
        onClick={(event) => event.stopPropagation()}>
        <h2 id="board-limit-title">{title}</h2>
        <p className="account-note">{lead}</p>
        <p className="account-note">To start a new board, delete one you’re finished with in My studio.</p>
        <div className="account-actions">
          <button type="button" className="primary-action" ref={first} onClick={onMyStudio}>Open My studio</button>
          <button type="button" onClick={onPublicRoom}>Draw in a public room</button>
          <button type="button" onClick={onDrawAlone}>Draw on my own</button>
          {onClose ? <button type="button" onClick={onClose}>Keep drawing here</button> : null}
        </div>
        {showPass ? (
          <p className="account-note">
            Jam Pass, the plan for grown-ups, keeps {Number(passBoards) > 0 ? `up to ${passBoards} boards` : "as many boards as you like"}.{" "}
            <a href="/jam-pass">About Jam Pass <span aria-hidden="true">↗</span></a>
          </p>
        ) : null}
      </section>
    </div>
  );
}
