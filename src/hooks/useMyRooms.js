// One data source for every rooms list: My studio's "My boards" and "Rooms
// you've been in", /rooms, the studio's Rooms panel and the homepage's "Jump
// back in" (docs/specs/site.md 6.3).
//
//   const data = useMyRooms({ token, roles, limit, enabled })
//   -> { status, source, rooms, boards, thumbs, hiddenPrivate, remove(code), deleteBoard(code) }
//
// Signed in (token): GET /api/me/rooms, then the card pictures one at a time
// from /api/me/rooms/:code/thumb. The server only offers a picture for a
// private room, whose members are invited (a public room's picture comes from
// one member's browser and could be anything).
//
// A device (no token): this device's recent rooms (src/utils/recentRooms.js),
// sent as code + name + key to POST /api/rooms/recent; only the rooms the
// server vouches for are shown, with whether anyone is painting there and when
// they fade. Pictures (private rooms, deployments without accounts only) come
// from POST /api/rooms/recent-thumb. On a deployment with accounts a private
// room is never shown to a signed-out device; hiddenPrivate counts them for
// the "Sign in to see" line. A device with no entries makes no request at all.
// If the server can't be asked, the plain on-device list is shown (private
// rooms left out when accounts exist and nobody is signed in).
//
// status: "loading" | "ready". source: "account" | "device". roles filters by
// roomKind (src/utils/boardsApi.js): "owner" (a board), "owned", "cohost",
// "visited"; null shows every room. enabled: false makes no request (a list
// that is handed another hook's data). Object URLs are revoked on unmount.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isCloudConfigured } from "../utils/auth";
import {
  confirmDeviceRooms,
  deleteBoard as deleteBoardRequest,
  deviceRoomThumb,
  filterRoomsByRoles,
  hideAccountRoom,
  mergeDeviceRooms,
  plainDeviceRooms,
} from "../utils/boardsApi";
import { getRecentRooms, removeRecentRoom } from "../utils/recentRooms";

const THUMBS_MAX = 12; // each card picture is its own request

export default function useMyRooms({ token = null, roles = null, limit = THUMBS_MAX, enabled = true } = {}) {
  // { key, source, rooms, boards, hiddenPrivate }; `key` ties a result to the
  // token it was fetched for, so a stale answer never shows under a new session.
  const [result, setResult] = useState(null);
  const [thumbs, setThumbs] = useState({}); // code -> object URL
  const want = enabled ? (token ? `account:${token}` : "device") : null;

  useEffect(() => {
    if (!want) return undefined;
    let alive = true;
    const done = (value) => {
      if (alive) setResult({ key: want, ...value });
    };
    if (token) {
      fetch("/api/me/rooms", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" })
        .then((res) => {
          if (res.ok) return res.json();
          res.text().catch(() => ""); // read the refusal so the connection is freed
          return Promise.reject(new Error(String(res.status)));
        })
        .then((data) => done({
          source: "account",
          rooms: Array.isArray(data.rooms) ? data.rooms : [],
          boards: data.boards && typeof data.boards === "object" ? data.boards : null,
          hiddenPrivate: 0,
        }))
        // The account list could not be loaded: this device's own list, as before
        // (a signed-in person on their own device sees its private rooms too).
        .catch(() => done({ source: "device", boards: null, ...plainDeviceRooms(getRecentRooms()) }));
    } else {
      const entries = getRecentRooms();
      if (!entries.length) {
        done({ source: "device", rooms: [], boards: null, hiddenPrivate: 0 });
      } else {
        confirmDeviceRooms(entries)
          .then((confirmed) => done({ source: "device", boards: null, ...mergeDeviceRooms(entries, confirmed, { cloud: isCloudConfigured }) }))
          .catch(() => done({ source: "device", boards: null, ...plainDeviceRooms(entries, { hidePrivate: isCloudConfigured }) }));
      }
    }
    return () => {
      alive = false;
    };
  }, [want, token]);

  const current = result && result.key === want ? result : null;

  // Card pictures, one at a time (a grid is a dozen requests; no need to fire
  // them all at once), only for rooms the server says have one.
  const pictured = useMemo(() => {
    if (!current) return [];
    return current.rooms.filter((room) => room.thumb).slice(0, Math.max(0, limit));
  }, [current, limit]);

  // Pictures already fetched stay (a removed card does not refetch the rest);
  // all of them are revoked when the session changes and on unmount.
  const thumbsRef = useRef({});
  useEffect(() => () => {
    Object.values(thumbsRef.current).forEach((url) => URL.revokeObjectURL(url));
    thumbsRef.current = {};
    setThumbs({});
  }, [want]);

  useEffect(() => {
    if (!current || !pictured.length) return undefined;
    let alive = true;
    const entries = current.source === "device" ? new Map(getRecentRooms().map((entry) => [entry.code, entry])) : null;
    (async () => {
      for (const room of pictured) {
        if (!alive) break;
        if (thumbsRef.current[room.code]) continue;
        try {
          let blob = null;
          if (entries) {
            blob = await deviceRoomThumb(entries.get(room.code));
          } else {
            const res = await fetch(`/api/me/rooms/${encodeURIComponent(room.code)}/thumb`, {
              headers: { Authorization: `Bearer ${token}` },
            });
            if (res.ok) blob = await res.blob();
            else await res.text().catch(() => "");
          }
          if (!blob || !alive) continue;
          const url = URL.createObjectURL(blob);
          thumbsRef.current = { ...thumbsRef.current, [room.code]: url };
          setThumbs(thumbsRef.current);
        } catch { /* a missing picture just shows the tile */ }
      }
    })();
    return () => {
      alive = false;
    };
  }, [current, pictured, token]);

  const forget = useCallback((code, boards) => {
    setResult((now) => (now ? {
      ...now,
      rooms: now.rooms.filter((room) => room.code !== code),
      boards: boards !== undefined ? boards : now.boards,
    } : now));
  }, []);

  // "Remove from this list" for a room you only visited. Resolves to
  // { ok, error }; the room itself is untouched.
  const remove = useCallback(async (code) => {
    if (!current) return { ok: false, error: "not_ready" };
    if (current.source === "account") {
      const answer = await hideAccountRoom(token, code);
      if (answer.ok || answer.error === "not_found") forget(code);
      return answer.ok || answer.error === "not_found" ? { ok: true } : answer;
    }
    removeRecentRoom(code);
    forget(code);
    return { ok: true };
  }, [current, token, forget]);

  // Delete a board this account owns, for good. Resolves to deleteBoard's
  // answer; on success the card goes and the board count updates.
  const deleteBoard = useCallback(async (code) => {
    if (!token) return { ok: false, status: 0, error: "signin_required" };
    const answer = await deleteBoardRequest(token, code);
    if (answer.ok) forget(code, answer.quota);
    return answer;
  }, [token, forget]);

  const rooms = useMemo(() => (current ? filterRoomsByRoles(current.rooms, roles) : []), [current, roles]);

  return {
    status: !want || current ? "ready" : "loading",
    source: current ? current.source : token ? "account" : "device",
    rooms,
    allRooms: current ? current.rooms : [],
    boards: current ? current.boards : null,
    thumbs,
    hiddenPrivate: current ? current.hiddenPrivate : 0,
    remove,
    deleteBoard,
  };
}
