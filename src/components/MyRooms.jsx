// "My rooms", pick up where you left off. A signed-in person's own rooms,
// most recently touched first: rooms they own or co-host and rooms they've
// been in, each with whether anyone is there right now and their OWN last
// chat line there (never anyone else's words). Signed out, this device's
// recent rooms that the server can vouch for. Data: src/hooks/useMyRooms.js.
//
// A picture is shown only for a private room (its members are invited); every
// other room shows its featured emoji or a plain tile, because room pictures
// come from one member's browser and are not checked against the canvas.
//
// Two layouts: "grid" (/rooms and My studio) and "list" (the studio's Rooms modal).
//
// Optional props:
//   roles     which kinds of room to show (src/utils/boardsApi.js roomKind):
//             ["owner"] for My boards, ["owned", "cohost", "visited"] for the rest
//   onDelete  show a two-step Delete on board cards; called with the server's
//             answer after a board is deleted ({ ok: true, quota })
//   onHide    show "Remove from this list" on rooms you only visited; called
//             with the code once it is removed
//   data      another useMyRooms result to show (two lists, one request)
//   empty     the line shown when there is nothing to list (null: show nothing)

import { useState } from "react";
import useMyRooms from "../hooks/useMyRooms";
import { filterRoomsByRoles, roomKind } from "../utils/boardsApi";

function ago(ts) {
  if (!ts) return "";
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function fadesIn(ms) {
  if (ms == null || ms > 7 * 86400_000) return "";
  const days = Math.floor(ms / 86400_000);
  if (days >= 1) return `Fades in ${days}d, draw to keep it`;
  return `Fades in ${Math.max(1, Math.floor(ms / 3600_000))}h, draw to keep it`;
}

const DELETE_ERRORS = {
  in_use: "Someone is painting here right now. Try again when the board is empty.",
  busy: "This board can't be deleted right now. Try again later.",
};

export default function MyRooms({
  token = null,
  currentRoom = null,
  onJoin,
  variant = "grid",
  roles = null,
  onDelete = null,
  onHide = null,
  data = null,
  empty,
}) {
  const own = useMyRooms({ token, enabled: !data });
  const source = data || own;
  const rooms = filterRoomsByRoles(source.allRooms, roles);
  const thumbs = source.thumbs;
  const [confirming, setConfirming] = useState(null); // code waiting for "Yes, delete"
  const [busyCode, setBusyCode] = useState(null);
  const [note, setNote] = useState(null); // { code, text } next to a card, or { text } for the list

  if (source.status === "loading") {
    return <p className="account-note">Finding your rooms…</p>;
  }
  if (!rooms.length) {
    if (empty === null) return note ? <p className="account-note" role="status">{note.text}</p> : null;
    return (
      <>
        {note ? <p className="account-note" role="status">{note.text}</p> : null}
        <p className="account-note">
          {empty !== undefined
            ? empty
            : token
              ? "No rooms yet, jump into a public room or start your own below, and it'll show up here."
              : "Rooms you visit will show up here."}
        </p>
      </>
    );
  }

  async function confirmDelete(room) {
    setBusyCode(room.code);
    const answer = await source.deleteBoard(room.code);
    setBusyCode(null);
    setConfirming(null);
    if (answer.ok) {
      setNote({ text: "Board deleted." });
      if (onDelete) onDelete(answer);
    } else {
      setNote({ code: room.code, text: DELETE_ERRORS[answer.error] || "Couldn't delete the board. Try again in a bit." });
    }
  }

  async function hide(room) {
    setBusyCode(room.code);
    const answer = await source.remove(room.code);
    setBusyCode(null);
    if (answer.ok) {
      if (onHide) onHide(room.code);
    } else {
      setNote({ code: room.code, text: "Couldn't remove it from your list. Try again in a bit." });
    }
  }

  return (
    <>
      {note && !note.code ? <p className="account-note myrooms-status" role="status">{note.text}</p> : null}
      <ul className={variant === "list" ? "myrooms-list" : "myrooms-grid"}>
        {rooms.map((room) => {
          const here = room.code === currentRoom;
          const kind = roomKind(room);
          const status = room.users > 0
            ? `🟢 ${room.users} here now`
            : room.lastVisit
              ? `You were here ${ago(room.lastVisit)}`
              : room.lastActivity
                ? `Active ${ago(room.lastActivity)}`
                : `Room ${room.code}`;
          // A board nobody has drawn on stops using one of its owner's slots a
          // day after it was made (server/boards.js usesSlot).
          const idleBoard = kind === "owner" && room.board === true && room.usesSlot === false;
          const chat = room.myLastChat;
          const fade = room.private ? fadesIn(room.expiresInMs) : "";
          // A film counts as one board (its oldest part stands for it), but
          // the delete route takes boards only, so a film's card has no Delete.
          const showDelete = Boolean(onDelete) && kind === "owner" && room.board === true && room.film !== true;
          const showHide = Boolean(onHide) && kind === "visited";
          const title = room.title || `Room ${room.code}`;
          const cardNote = note && note.code === room.code ? note.text : null;
          return (
            <li key={room.code} className={`myroom${here ? " is-here" : ""}${room.users > 0 ? " is-live" : ""}`}>
              <span className="myroom-thumb" aria-hidden="true">
                {room.private && thumbs[room.code]
                  ? <img src={thumbs[room.code]} alt="" />
                  : <span>{room.emoji || (room.private ? "🔒" : "🎨")}</span>}
              </span>
              <span className="myroom-body">
                <span className="myroom-title">{title}</span>
                {room.local ? null : (
                  <span className="myroom-badges">
                    <span>{room.private ? "🔒 Private" : "🌍 Public"}</span>
                    {room.role === "owner" ? <span>👑 Yours</span> : room.role === "cohost" ? <span>⭐ Co-host</span> : null}
                    {room.animation ? <span>🎬 Film</span> : null}
                    <span className="myroom-code">{room.code}</span>
                  </span>
                )}
                <span className="myroom-meta">
                  {here ? "You're here now" : idleBoard ? "Nothing drawn yet · doesn't use a board" : status}
                </span>
                {chat ? (
                  <span className="myroom-chat" title={chat.message || "a doodle"}>
                    💬 You: {chat.message ? `“${chat.message}”` : "a doodle"} · {ago(chat.ts)}
                  </span>
                ) : null}
                {fade ? <span className="myroom-fade">⏳ {fade}</span> : null}
                {cardNote ? <span className="myroom-note" role="status">{cardNote}</span> : null}
              </span>
              <button type="button" className="myroom-go" disabled={here} onClick={() => onJoin(room.code)}>
                {here ? "Here" : "Continue →"}
              </button>
              {showDelete || showHide ? (
                <span className="myroom-actions">
                  {showDelete && confirming !== room.code ? (
                    <button type="button" className="myroom-quiet" disabled={busyCode === room.code}
                      onClick={() => { setNote(null); setConfirming(room.code); }}>
                      Delete
                    </button>
                  ) : null}
                  {showDelete && confirming === room.code ? (
                    <span className="myroom-confirm" role="group" aria-label={`Delete ${title}`}>
                      <span>Delete “{title}” for good? Everyone’s drawings on it go too.</span>
                      <button type="button" className="myroom-quiet is-danger" disabled={busyCode === room.code}
                        onClick={() => confirmDelete(room)}>
                        Yes, delete
                      </button>
                      <button type="button" className="myroom-quiet" disabled={busyCode === room.code}
                        onClick={() => setConfirming(null)}>
                        Keep
                      </button>
                    </span>
                  ) : null}
                  {showHide ? (
                    <button type="button" className="myroom-quiet" disabled={busyCode === room.code} onClick={() => hide(room)}>
                      Remove from this list
                    </button>
                  ) : null}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
