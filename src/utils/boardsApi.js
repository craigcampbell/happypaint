// Saved boards and "Rooms you've been in": the small client for the server
// routes behind them (docs/specs/site.md 4.2 and 6.3), plus the pure helpers
// useMyRooms builds its lists with (unit-tested in test/recent-rooms-client.test.mjs).
//
// Account routes take the session's access token. The two device routes take
// no account: a device proves it was in a room with the mention key the room
// issued to it on join (src/utils/recentRooms.js keeps it with the entry).
// Nothing here stores anything in the browser.

import { getDeviceKey } from "./deviceIdentity.js";

const DEVICE_ROOMS_MAX = 8; // the server reads at most 8 entries

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function authHeaders(token) {
  return { Authorization: `Bearer ${token}` };
}

// { owned, limit, enforced, full, plan } for this account. Throws on any failure
// (offline, 5xx, signed out), so a caller can fall back to letting the server decide.
export async function fetchBoardQuota(token, { fetchImpl = fetch } = {}) {
  if (!token) throw new Error("signin_required");
  const res = await fetchImpl("/api/me/boards", { headers: authHeaders(token), cache: "no-store" });
  if (!res.ok) throw new Error(String(res.status));
  const body = await readJson(res);
  if (!body || typeof body.owned !== "number") throw new Error("bad_answer");
  return body;
}

// Delete a board this account owns, for good.
// { ok: true, quota } | { ok: false, status, error } where error is one of
// "not_found", "in_use", "busy", "rate_limited", "signin_required" or "network".
export async function deleteBoard(token, code, { fetchImpl = fetch } = {}) {
  if (!token || !code) return { ok: false, status: 0, error: "signin_required" };
  try {
    const res = await fetchImpl(`/api/me/boards/${encodeURIComponent(code)}`, {
      method: "DELETE",
      headers: authHeaders(token),
      cache: "no-store",
    });
    const body = await readJson(res);
    if (res.ok && body && body.ok) {
      const quota = { ...body };
      delete quota.ok;
      return { ok: true, quota };
    }
    return { ok: false, status: res.status, error: (body && body.error) || "failed" };
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
}

// "Remove from this list" for an account: the room itself is untouched.
// { ok: true } | { ok: false, status, error } ("owned", "cohost", "not_found", ...).
export async function hideAccountRoom(token, code, { fetchImpl = fetch } = {}) {
  if (!token || !code) return { ok: false, status: 0, error: "signin_required" };
  try {
    const res = await fetchImpl(`/api/me/rooms/${encodeURIComponent(code)}`, {
      method: "DELETE",
      headers: authHeaders(token),
      cache: "no-store",
    });
    const body = await readJson(res);
    if (res.ok) return { ok: true };
    return { ok: false, status: res.status, error: (body && body.error) || "failed" };
  } catch {
    return { ok: false, status: 0, error: "network" };
  }
}

// The device entries that carry a capability the server can check:
// [{ code, name, key }], newest first, at most 8.
export function deviceCapabilities(entries) {
  return (Array.isArray(entries) ? entries : [])
    .filter((entry) => entry && entry.code && entry.watchName && entry.mentionKey)
    .slice(0, DEVICE_ROOMS_MAX)
    .map((entry) => ({ code: entry.code, name: entry.watchName, key: entry.mentionKey }));
}

// Ask the server which of this device's rooms it can vouch for. Resolves to the
// server's list ([] when there is nothing to ask); throws on any failure.
export async function confirmDeviceRooms(entries, { fetchImpl = fetch, userKey } = {}) {
  const rooms = deviceCapabilities(entries);
  if (!rooms.length) return [];
  const key = userKey !== undefined ? userKey : getDeviceKey();
  const res = await fetchImpl("/api/rooms/recent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    body: JSON.stringify({ userKey: key || undefined, rooms }),
  });
  if (!res.ok) throw new Error(String(res.status));
  const body = await readJson(res);
  if (!body || !Array.isArray(body.rooms)) throw new Error("bad_answer");
  return body.rooms;
}

// A private room's picture for the device that holds its key (deployments
// without accounts only). A Blob, or null when there is none.
export async function deviceRoomThumb(entry, { fetchImpl = fetch } = {}) {
  if (!entry || !entry.code || !entry.watchName || !entry.mentionKey) return null;
  try {
    const res = await fetchImpl("/api/rooms/recent-thumb", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ code: entry.code, name: entry.watchName, key: entry.mentionKey }),
    });
    if (!res.ok) return null;
    return await res.blob();
  } catch {
    return null;
  }
}

// The device's rooms the server confirmed, in the device's own order, as list
// cards. Only confirmed rooms are shown; an entry the server does not vouch for
// stays in storage, it is just not shown. hiddenPrivate counts the private
// rooms left out for a signed-out device on a deployment with accounts (the
// server's { signin: true } answers, plus unconfirmed entries the device marked
// private when `cloud` is on), for the "Sign in to see" line.
export function mergeDeviceRooms(entries, confirmed, { cloud = false } = {}) {
  const facts = new Map((Array.isArray(confirmed) ? confirmed : []).filter((r) => r && r.code).map((r) => [r.code, r]));
  const rooms = [];
  let hiddenPrivate = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.code) continue;
    const fact = facts.get(entry.code);
    if (!fact) {
      if (cloud && entry.private === true) hiddenPrivate += 1;
      continue;
    }
    if (fact.signin) {
      hiddenPrivate += 1;
      continue;
    }
    rooms.push({
      code: entry.code,
      title: fact.title || entry.title || null,
      emoji: fact.emoji || null,
      private: fact.private === true,
      role: "visited",
      users: Number(fact.users) || 0,
      lastActivity: Number(fact.lastActivity) || null,
      lastVisit: Number(entry.ts) || null,
      expiresInMs: fact.expiresInMs == null ? null : Number(fact.expiresInMs),
      thumb: fact.thumb === true,
      device: true,
    });
  }
  return { rooms, hiddenPrivate };
}

// The plain on-device list (the server could not be asked): what the list
// showed before the server could vouch for rooms. With `hidePrivate` (accounts
// exist and nobody is signed in) rooms the device marked private are left out.
export function plainDeviceRooms(entries, { hidePrivate = false } = {}) {
  const rooms = [];
  let hiddenPrivate = 0;
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !entry.code) continue;
    if (hidePrivate && entry.private === true) {
      hiddenPrivate += 1;
      continue;
    }
    rooms.push({ code: entry.code, title: entry.title || null, lastVisit: Number(entry.ts) || null, role: "visited", local: true });
  }
  return { rooms, hiddenPrivate };
}

// Which list a room belongs to:
//   "owner"   a board this account owns (shown under My boards)
//   "owned"   a room it owns that is not a board (a Messy Bots game, a friend-pair room)
//   "cohost"  a room it co-hosts
//   "visited" a room it has been in (every device room)
export function roomKind(room) {
  if (!room) return "visited";
  if (room.role === "owner") return room.board === false ? "owned" : "owner";
  if (room.role === "cohost") return "cohost";
  return "visited";
}

// The rooms whose kind is in `roles` (null or empty: every room).
export function filterRoomsByRoles(rooms, roles) {
  const list = Array.isArray(rooms) ? rooms : [];
  if (!Array.isArray(roles) || !roles.length) return list;
  return list.filter((room) => roles.includes(roomKind(room)));
}
