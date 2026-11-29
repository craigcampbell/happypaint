// Sketchbook API client (docs/SKETCHBOOKS-CONTRACT.md).
//
// Thin fetch wrappers for the October sketchbook REST surface. Auth rides
// the PocketBase session exactly like the artist-gallery calls
// (Authorization: Bearer <access_token>); every endpoint also answers
// without one for the public read paths. Components stay fixture-testable:
// these functions only shape requests, they never hold state.
//
// New books and pages closed on 2026-11-29 (the server answers 410), so there
// are no create, guest-start or add-page calls here any more: only what an
// existing book needs.

async function apiFetch(path, { method = "GET", session = null, body = null, deviceKey = null } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (deviceKey) headers["X-Drawesome-Device-Key"] = deviceKey;
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;
  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      cache: "no-store",
      body: body == null ? null : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, json: null, error: "offline" };
  }
  let json = null;
  try { json = await res.json(); } catch { /* not json */ }
  return { ok: res.ok, status: res.status, json, error: json?.error || null };
}

// Owner-only visibility switch. The server returns the fresh owner view; a
// public→private downgrade immediately sweeps strangers out of every page
// room server-side.
export function setSketchbookVisibility(bookId, isPublic, session) {
  return apiFetch(`/api/sketchbooks/${encodeURIComponent(bookId)}/visibility`, {
    method: "POST",
    session,
    body: { public: isPublic === true },
  });
}

// The signed-in owner's own October book (404 when there is none).
export function fetchMySketchbook(session) {
  return apiFetch("/api/sketchbooks/mine", { session });
}

// Public book reader (owner view when the session owns it).
export function fetchSketchbook(bookId, session = null) {
  return apiFetch(`/api/sketchbooks/${encodeURIComponent(bookId)}`, { session });
}

// Banner data for one page room (404 not_a_page for ordinary rooms). The
// optional `deviceKey` is THIS browser's own key ('drawesome:userkey:v1', the
// same one the WS auth frame sends): for an UNSAVED (guest) book's page it is
// the only way the server can tell the caller "this is your device's book"
// (unsaved/isGuestOwner/canDraw). It never widens access to anyone else.
export function fetchSketchbookByRoom(roomCode, session = null, deviceKey = null) {
  return apiFetch(`/api/sketchbooks/by-room/${encodeURIComponent(roomCode)}`, { session, deviceKey });
}

export function mintSketchbookInvite(bookId, session) {
  return apiFetch(`/api/sketchbooks/${encodeURIComponent(bookId)}/invites`, { method: "POST", session });
}

export function revokeSketchbookInvite(bookId, inviteId, session) {
  return apiFetch(
    `/api/sketchbooks/${encodeURIComponent(bookId)}/invites/${encodeURIComponent(inviteId)}/revoke`,
    { method: "POST", session },
  );
}

export function revokeSketchbookArtist(bookId, profileId, session) {
  return apiFetch(`/api/sketchbooks/${encodeURIComponent(bookId)}/artists/revoke`, {
    method: "POST",
    session,
    body: { profileId },
  });
}

export function acceptSketchbookInvite(token, session) {
  return apiFetch("/api/sketchbooks/accept", { method: "POST", session, body: { token } });
}

// Save (claim) a device-started book under the signed-in account. The account
// adopts the book; if it already has one for the event the unsaved pages MERGE
// into it. 400 bad_token / 404 claim_invalid for an unknown or spent token.
export function claimSketchbook(token, session) {
  return apiFetch("/api/sketchbooks/claim", { method: "POST", session, body: { token } });
}
