// "Invite a friend" (chat spec 2.6): from a room's Invite friends button, when the account inbox is on and the
// painter is signed in. It lists their accepted friends (GET /api/friends) and sends one an invitation to this room
// (POST /api/inbox/invite), which lands in the friend's inbox. "Copy link instead" opens today's share sheet.
// Nothing is stored in the browser.
import { useEffect, useRef, useState } from "react";
import { friendsApi } from "../utils/friendsApi";
import { inboxApi } from "../hooks/useInboxCount";
import "./chat-check.css";

const ERRORS = {
  not_friends: "You can only invite friends.",
  not_in_room: "Join the room first, then invite.",
  solo_room: "This practice room is just for you.",
  slow_down: "That’s a lot of invitations. Try again later.",
  rate_limited: "Please wait a moment before trying again.",
  inbox_disabled: "Invitations aren’t available right now. Copy the link instead.",
};

export default function InviteFriendSheet({ token, roomId, onCopyLink, onClose }) {
  const [friends, setFriends] = useState(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState("");
  const [sent, setSent] = useState(() => new Set());
  const [notice, setNotice] = useState("");
  const closeRef = useRef(null);

  useEffect(() => {
    const controller = new AbortController();
    friendsApi(token, "", { signal: controller.signal })
      .then((view) => setFriends(view.friends || []))
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [token]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const invite = async (friend) => {
    if (busy) return;
    setBusy(friend.code);
    setNotice("");
    try {
      await inboxApi(token, "/invite", { method: "POST", body: { friend: friend.code, room: roomId } });
      setSent((prev) => new Set(prev).add(friend.code));
      setNotice(`Invitation sent to ${friend.name}.`);
    } catch (error) {
      setNotice(ERRORS[error?.code] || "The invitation couldn’t be sent. Try again.");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="modal-backdrop invite-friend-backdrop" role="presentation" onClick={onClose}>
      <div className="studio-modal invite-friend-sheet" role="dialog" aria-modal="true" aria-labelledby="invite-friend-title" onClick={(event) => event.stopPropagation()}>
        <div className="modal-title-row">
          <h2 id="invite-friend-title">Invite a friend</h2>
          <button ref={closeRef} type="button" className="invite-friend-close" onClick={onClose} aria-label="Close">×</button>
        </div>
        {failed ? <p className="invite-friend-note" role="alert">Your friends list couldn’t load.</p>
          : !friends ? <p className="invite-friend-note" role="status">Opening your friends list…</p>
          : !friends.length ? <p className="invite-friend-note">
            When someone accepts your friend code, you can invite them here. <a href="/friends" target="_blank" rel="noopener noreferrer">Find friends</a>
          </p>
          : <ul className="invite-friend-list">
            {friends.map((friend) => (
              <li key={friend.code}>
                <span className="invite-friend-name">{friend.name}</span>
                <button type="button" className="invite-friend-send" disabled={Boolean(busy) || sent.has(friend.code)} onClick={() => invite(friend)}
                  aria-label={sent.has(friend.code) ? `Invitation sent to ${friend.name}` : `Send invite to ${friend.name}`}>
                  {sent.has(friend.code) ? "Sent" : busy === friend.code ? "Sending…" : "Send invite"}
                </button>
              </li>
            ))}
          </ul>}
        {notice ? <p className="invite-friend-note" role="status">{notice}</p> : null}
        <button type="button" className="invite-friend-copy" onClick={onCopyLink}>Copy link instead</button>
      </div>
    </div>
  );
}
