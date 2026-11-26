import { useEffect, useState } from "react";
import { planErrorText, planFetch } from "../utils/planApi";
import "./events.css";

// "Invite friends" for a planned event's owner (spec 4.11, 5.7.4, 5.7.5): accepted friends
// from /api/friends, as checkboxes, at most 20 a plan. An invitation shows the host's words
// to someone who opened no link, so it is a friend message: this renders nothing unless the
// site has friend messages on (features.messages) and the person has at least one friend.
// Invited friends see the event under "My events" on /events; nobody gets a notification.
//
// Props: plan (an OwnerView), token, onInvited(plan).

const MAX_INVITED = 20;

export default function PlanInviteFriends({ plan, token, onInvited }) {
  const [friends, setFriends] = useState(null); // null while loading; [] when there is nothing to show
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(() => new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    planFetch("/api/friends", { token })
      .then(({ ok, data }) => {
        if (!active) return;
        const list = ok && data?.features?.messages === true && Array.isArray(data.friends) ? data.friends : [];
        setFriends(list.filter((f) => f && typeof f.code === "string"));
      })
      .catch(() => { if (active) setFriends([]); });
    return () => { active = false; };
  }, [token]);

  if (!token || !friends?.length) return null;
  const already = new Set((plan.invitedFriends || []).map((f) => f.code));
  const room = MAX_INVITED - already.size - picked.size;
  const nameOf = (code) => friends.find((f) => f.code === code)?.name || code;

  const toggle = (code) => {
    setNotice("");
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(code)) next.delete(code); else next.add(code);
      return next;
    });
  };

  async function send(event) {
    event.preventDefault();
    if (!picked.size) return;
    setBusy(true);
    setNotice("");
    try {
      const { ok, data } = await planFetch(`/api/plans/${encodeURIComponent(plan.id)}/invite`, { token, method: "POST", body: { codes: [...picked] } });
      if (!ok || !data?.plan) { setNotice(planErrorText(data)); return; }
      const skipped = Array.isArray(data.skipped) ? data.skipped : [];
      const invited = [...picked].filter((code) => !skipped.includes(code));
      const parts = [];
      if (invited.length) parts.push(`Invited ${invited.map(nameOf).join(", ")}. They’ll see it in My events on the events calendar.`);
      if (skipped.length) parts.push(`${skipped.map(nameOf).join(", ")} ${skipped.length === 1 ? "has" : "have"} turned off messages, so ${skipped.length === 1 ? "wasn’t" : "weren’t"} invited.`);
      setPicked(new Set());
      setNotice(parts.join(" "));
      onInvited?.(data.plan);
    } catch {
      setNotice(planErrorText(null));
    } finally {
      setBusy(false);
    }
  }

  return <div className="plan-invite">
    {!open ? <button type="button" className="plan-invite-open" aria-expanded="false" onClick={() => setOpen(true)}>Invite friends</button>
      : <form onSubmit={send}>
        <fieldset>
          <legend>Invite friends</legend>
          <p className="plan-invite-help">Friends you invite see this event in their Drawesome calendar. Up to {MAX_INVITED}.</p>
          <ul>
            {friends.map((f) => {
              const done = already.has(f.code);
              const checked = done || picked.has(f.code);
              return <li key={f.code}><label>
                <input type="checkbox" checked={checked} disabled={busy || done || (!checked && room <= 0)} onChange={() => toggle(f.code)} />
                <span>{f.name}{done ? " · invited" : ""}</span>
              </label></li>;
            })}
          </ul>
        </fieldset>
        <div className="plan-invite-actions">
          <button type="submit" className="primary-action" disabled={busy || !picked.size}>{busy ? "Inviting…" : "Invite"}</button>
          <button type="button" onClick={() => { setOpen(false); setPicked(new Set()); }}>Done</button>
        </div>
      </form>}
    <p role="status" aria-live="polite" className="plan-invite-status">{notice}</p>
  </div>;
}
