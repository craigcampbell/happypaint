// "Jump back in" on the homepage (docs/specs/site.md 2.5): your newest rooms in
// one row right after the masthead (2 on phones, up to 4 from 900 px; the CSS
// hides the rest). Data: src/hooks/useMyRooms.js, the same source as My studio
// and /rooms.
//
// - Signed in: the account's rooms (boards, co-hosted and visited).
// - Signed out: this device's rooms that the server vouches for. On a site with
//   accounts a private room is never shown to a signed-out device.
// - A first-time visitor (no rooms on this device and no stored session, both
//   known at once from localStorage) gets no section and no request.
// - A returning visitor gets the row's height kept from the first paint
//   (placeholder cards for the rooms it can expect: the device's rooms that
//   carry a key, or four for a stored session). The row is always exactly one
//   line of cards, so it is as tall with one confirmed room as with four, and
//   the row arriving never pushes "Pick a public canvas" under a finger. If
//   nothing is confirmed it goes (spec 2.5: "collapsed if nothing is confirmed").
// - A signed-in account whose list was empty last time on this device gets no
//   reserved row (the list is still asked for, and shows if rooms arrived), so
//   an account with no rooms yet does not see the row collapse on every visit.
//   The device remembers only "rooms" or "none" (JUMP_BACK_IN_HINT_KEY, in the
//   wipe list of src/utils/accountDeletion.js).
// - A picture only for a private room (its members are invited); every other
//   room shows its emoji or a plain tile.
// The live count is people only (room.users); bots are never counted.

import { useEffect, useState } from "react";
import useMyRooms from "../hooks/useMyRooms";
import { getSession, hasStoredSession, isCloudConfigured, onAuthStateChange } from "../utils/auth";
import { getRecentRooms } from "../utils/recentRooms";
import { DiscoveryLink } from "./DiscoveryPage";
import "./jump-back-in.css";

const SHOWN = 4;
// Whether the signed-in account had any rooms on its last homepage visit here.
const JUMP_BACK_IN_HINT_KEY = "happypaint:jump-back-in:v1";

function readHint() {
  try {
    return window.localStorage.getItem(JUMP_BACK_IN_HINT_KEY);
  } catch {
    return null;
  }
}

function writeHint(value) {
  try {
    if (readHint() !== value) window.localStorage.setItem(JUMP_BACK_IN_HINT_KEY, value);
  } catch {
    // best-effort: without it the row is reserved as before
  }
}

function ago(ts) {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function metaLine(room) {
  if (room.users > 0) return `${room.users} painting now`;
  if (room.lastVisit) return `You were here ${ago(room.lastVisit)}`;
  if (room.lastActivity) return `Active ${ago(room.lastActivity)}`;
  return "Pick up where you left off";
}

export default function JumpBackIn({ onNavigate }) {
  // Known at once: should the list be asked for (returning), and how many
  // placeholder cards hold the row's height until it answers (expected)?
  // Not returning = no section and no request.
  const [{ returning, expected }] = useState(() => {
    try {
      if (isCloudConfigured && hasStoredSession()) {
        return { returning: true, expected: readHint() === "none" ? 0 : SHOWN };
      }
      const checkable = getRecentRooms().filter((entry) => entry && entry.code && entry.watchName && entry.mentionKey
        && !(isCloudConfigured && entry.private === true));
      const count = Math.min(SHOWN, checkable.length);
      return { returning: count > 0, expected: count };
    } catch {
      return { returning: false, expected: 0 };
    }
  });
  // undefined while the stored session is being read.
  const [session, setSession] = useState(() => (returning && isCloudConfigured && hasStoredSession() ? undefined : null));
  useEffect(() => {
    if (!returning || !isCloudConfigured) return undefined;
    let active = true;
    let changed = false;
    const unsubscribe = onAuthStateChange((value) => { changed = true; if (active) setSession(value || null); });
    getSession().then((value) => { if (active && !changed) setSession(value || null); }).catch(() => { if (active && !changed) setSession(null); });
    return () => { active = false; unsubscribe(); };
  }, [returning]);

  const token = session?.access_token || null;
  const data = useMyRooms({ token, limit: SHOWN, enabled: returning && session !== undefined });
  const loading = session === undefined || data.status === "loading";
  // Only rooms the server confirmed (a plain on-device fallback is not shown here).
  const rooms = loading ? [] : data.allRooms.filter((room) => room && room.code && !room.local).slice(0, SHOWN);
  const accountAnswer = !loading && token && data.source === "account" ? (rooms.length ? "rooms" : "none") : null;
  useEffect(() => {
    if (accountAnswer) writeHint(accountAnswer);
  }, [accountAnswer]);
  if (!returning) return null;
  if (loading ? !expected : !rooms.length) return null;

  return (
    <section className="jump-back-in" aria-labelledby="jump-back-title" aria-busy={loading ? "true" : undefined}>
      <div className="jbi-heading">
        <h2 id="jump-back-title">Jump back in</h2>
        <DiscoveryLink href="/me#studio-rooms-title" onNavigate={onNavigate}>All your rooms <span aria-hidden="true">↗</span></DiscoveryLink>
      </div>
      <ul className="jbi-grid">
        {loading
          ? Array.from({ length: expected }, (_, n) => (
            <li key={n} className="jbi-placeholder" aria-hidden="true">
              <span className="jbi-card">
                <span className="jbi-picture" />
                <span className="jbi-title">&nbsp;</span>
                <span className="jbi-meta">&nbsp;</span>
              </span>
            </li>
          ))
          : rooms.map((room) => {
            const title = room.title || `Room ${room.code}`;
            const picture = room.private && data.thumbs[room.code];
            return (
              <li key={room.code}>
                <DiscoveryLink href={`/join/${encodeURIComponent(room.code)}`} onNavigate={onNavigate}
                  className={`jbi-card${room.users > 0 ? " is-live" : ""}`}>
                  <span className="jbi-picture">
                    {picture
                      ? <img src={picture} alt="" />
                      : <span aria-hidden="true">{room.emoji || (room.private ? "🔒" : "🎨")}</span>}
                  </span>
                  <span className="jbi-title">{title}</span>
                  <span className="jbi-meta">{metaLine(room)}</span>
                </DiscoveryLink>
              </li>
            );
          })}
      </ul>
    </section>
  );
}
